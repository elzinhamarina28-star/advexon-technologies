// Official WhatsApp reply delivery (Graph API) with a claim-based state
// machine on wa_messages, so webhook retries never send the same reply twice.
// Without a token or outside the 24h window nothing is faked: the stored
// reply is marked 'sem_envio' with an honest reason for the inbox.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';
import {
  metaConfig, sendTemplateMessage, sendTextMessage, MetaGraphError,
  type GraphDeps, type MetaConfig,
} from './meta-graph.server';
import { decryptToken } from './token-crypto.server';

type Db = SupabaseClient<Database>;
export type OfficialChannel = {
  company_id: string;
  status: string;
  phone_number_id: string | null;
  waba_id: string | null;
  access_token_ciphertext: string | null;
};
export type DeliveryOutcome = {
  state: 'enviado' | 'ja_enviado' | 'sem_envio' | 'falhou';
  notice: string;
  retryable: boolean;
};
export type SenderDeps = GraphDeps & {
  config?: MetaConfig;
  env?: Record<string, string | undefined>;
  now?: () => Date;
  sendText?: typeof sendTextMessage;
};

export const WINDOW_MS = 24 * 3600 * 1000;

export function withinServiceWindow(lastInboundAt: string | null, now: Date): boolean {
  if (!lastInboundAt) return false;
  const at = new Date(lastInboundAt).getTime();
  return Number.isFinite(at) && now.getTime() - at < WINDOW_MS && at <= now.getTime() + 5 * 60 * 1000;
}

/** Channel token first; env token only for the exact configured test number. */
export function resolveChannelToken(
  channel: OfficialChannel, env: Record<string, string | undefined> = process.env,
): string | null {
  if (channel.access_token_ciphertext) {
    try { return decryptToken(channel.access_token_ciphertext, env); } catch { return null; }
  }
  const envToken = env['WHATSAPP_ACCESS_TOKEN']?.trim();
  const envPhone = env['WHATSAPP_PHONE_NUMBER_ID']?.trim();
  if (envToken && envPhone && channel.phone_number_id && envPhone === channel.phone_number_id) return envToken;
  return null;
}

async function mark(db: Db, companyId: string, messageId: string, patch: Record<string, unknown>) {
  await db.from('wa_messages')
    .update({ ...patch, delivery_updated_at: new Date().toISOString() } as never)
    .eq('id', messageId).eq('company_id', companyId);
}

export async function deliverOfficialReply(
  db: Db,
  args: { channel: OfficialChannel; conversationId: string; messageId: string; toWaId: string; body: string },
  deps: SenderDeps = {},
): Promise<DeliveryOutcome> {
  const cfg = deps.config ?? metaConfig(deps.env);
  const env = deps.env ?? process.env;
  const now = deps.now?.() ?? new Date();
  const { channel, messageId } = args;
  const companyId = channel.company_id;

  const { data: current } = await db.from('wa_messages')
    .select('delivery_status,provider_message_id,delivery_updated_at')
    .eq('id', messageId).eq('company_id', companyId).maybeSingle();
  if (current?.provider_message_id || ['enviado', 'entregue', 'lido'].includes(current?.delivery_status ?? '')) {
    return { state: 'ja_enviado', notice: 'Resposta já enviada pelo WhatsApp oficial.', retryable: false };
  }
  // Claim: only one attempt may move the reply to 'enviando'. A claim stuck
  // for over 5 minutes (crashed process) may be reclaimed on retry.
  const claim = async (staleBefore: string | null) => {
    let query = db.from('wa_messages')
      .update({ delivery_status: 'enviando', delivery_updated_at: now.toISOString() })
      .eq('id', messageId).eq('company_id', companyId);
    query = staleBefore
      ? query.eq('delivery_status', 'enviando').lt('delivery_updated_at', staleBefore)
      : query.in('delivery_status', ['pendente', 'falhou', 'sem_envio']);
    const { data } = await query.select('id');
    return Array.isArray(data) ? data.length > 0 : !!data;
  };
  const claimed = await claim(null)
    || await claim(new Date(now.getTime() - 5 * 60 * 1000).toISOString());
  if (!claimed) {
    return { state: 'ja_enviado', notice: 'O envio desta resposta já está em andamento ou concluído.', retryable: false };
  }

  const fail = async (state: 'sem_envio' | 'falhou', notice: string, retryable = false): Promise<DeliveryOutcome> => {
    await mark(db, companyId, messageId, { delivery_status: state, delivery_error: notice.slice(0, 500) });
    return { state, notice, retryable };
  };

  if (channel.status !== 'ativo' || !channel.phone_number_id) {
    return fail('sem_envio', 'Canal oficial não está ativo; a resposta ficou registrada sem envio.');
  }
  const token = resolveChannelToken(channel, env);
  if (!token) {
    return fail('sem_envio', 'Token do WhatsApp oficial indisponível; a resposta ficou registrada sem envio. Reconecte o canal.');
  }
  const { data: conv } = await db.from('wa_conversations')
    .select('last_inbound_at').eq('id', args.conversationId).eq('company_id', companyId).maybeSingle();
  if (!withinServiceWindow(conv?.last_inbound_at ?? null, now)) {
    return fail('sem_envio', 'Fora da janela de 24 horas do WhatsApp: a resposta ficou registrada e só um modelo aprovado pode ser enviado.');
  }
  try {
    const send = deps.sendText ?? sendTextMessage;
    const sent = await send(cfg, token, channel.phone_number_id, args.toWaId, args.body, deps);
    await mark(db, companyId, messageId, {
      delivery_status: 'enviado', provider_message_id: sent.providerMessageId, delivery_error: null,
    });
    return { state: 'enviado', notice: 'Resposta enviada pelo WhatsApp oficial.', retryable: false };
  } catch (error) {
    if (error instanceof MetaGraphError) {
      return fail(error.kind === 'window' ? 'sem_envio' : 'falhou', error.summary(), error.retryable);
    }
    return fail('falhou', 'Falha inesperada ao enviar pelo WhatsApp oficial.', true);
  }
}

/**
 * Explicit approved-template send for outside the 24h window. Deliberately
 * not used for automatic replies: a template is not the Athena's answer, so
 * marking her reply as sent with different content would be dishonest.
 */
export async function sendOfficialTemplate(
  channel: OfficialChannel, toWaId: string,
  template: { name: string; language: string }, deps: SenderDeps = {},
): Promise<{ providerMessageId: string }> {
  const cfg = deps.config ?? metaConfig(deps.env);
  const token = resolveChannelToken(channel, deps.env ?? process.env);
  if (channel.status !== 'ativo' || !channel.phone_number_id || !token) {
    throw new MetaGraphError('auth', 'Canal oficial não está ativo ou o token está indisponível.');
  }
  return sendTemplateMessage(cfg, token, channel.phone_number_id, toWaId, template, deps);
}
