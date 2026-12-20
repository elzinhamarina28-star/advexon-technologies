// Server-side Athena attendant core shared by the simulator and the official
// WhatsApp webhook (unit tested with a fake client). The inbound message enters
// through the same ingest path; only the reply transport differs: the
// simulator stores the reply, the official channel also delivers it via the
// Graph API sender injected by the webhook.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';
import { meteredGemini } from '../shared/metered-gemini';
import { geminiConfigured, type AgentReply, type ChatMsg } from '../shared/gemini';
import { canUseAgent, parseSubscription } from '../client-app/entitlements';
import { ingestInbound } from './ingest';
import {
  buildContext, buildSystemPrompt, normalizeChannel, quickReply, silenceReason, wantsHuman,
  type ChannelSettings, type StoredMessage,
} from './attendant-rules';

type Db = SupabaseClient<Database>;
export type AttendantOutcome = {
  replied: 'ai' | 'quick' | null;
  notice?: string;
  /** Stored reply awaiting official delivery (official channel only). */
  replyMessageId?: string;
  replyBody?: string;
};
export type SimulateOutcome = AttendantOutcome & { duplicate: boolean; conversationId: string | null };

type AskAi = (client: Db, userId: string, requestId: string, name: string, prompt: string, messages: ChatMsg[], model?: string, agentId?: 'athena') => Promise<AgentReply>;
export type AttendantDeps = {
  askAi?: AskAi;
  aiConfigured?: () => boolean;
  /** 'official' gates on whatsapp:attendant (GROWTH/PRO) and tracks delivery. */
  channel?: 'simulator' | 'official';
  /** Access check override (official webhook has no user session). */
  hasAccess?: () => Promise<boolean>;
};

export const AI_NOT_CONFIGURED_NOTICE =
  'Mensagem registrada no simulador. A IA real ainda não está configurada no servidor, então a Athena não respondeu — respostas automáticas de horário, endereço e encaminhamento para humano continuam funcionando com os dados cadastrados.';
export const AI_NOT_CONFIGURED_OFFICIAL_NOTICE =
  'Mensagem registrada. A IA real ainda não está configurada no servidor, então a Athena não respondeu automaticamente.';

const CHANNEL_COLUMNS = 'ai_enabled,prompt,business_hours,business_address,knowledge_base,handoff_message';

async function companyOf(client: Db) {
  const { data, error } = await client.rpc('my_company_id');
  if (error || !data) throw new Error('Não foi possível identificar sua empresa.');
  return data as string;
}

async function hasAthenaAccess(client: Db): Promise<boolean> {
  try {
    const { data, error } = await client.rpc('get_effective_subscription');
    if (error) return false;
    return canUseAgent(parseSubscription(data), 'athena');
  } catch { return false; }
}

export async function attendConversation(
  client: Db, userId: string, companyId: string, conversationId: string,
  inbound: { id: string; body: string }, deps: AttendantDeps = {},
): Promise<AttendantOutcome> {
  const askAi = deps.askAi ?? meteredGemini;
  const aiConfigured = deps.aiConfigured ?? geminiConfigured;
  const channel = deps.channel ?? 'simulator';
  const official = channel === 'official';
  // Explicit columns only: authenticated must never read the token column
  // (migration 0013 grants are per-column), and settings predate it anyway.
  const [{ data: ch }, { data: conv }, { data: company }] = await Promise.all([
    client.from('wa_channels').select(CHANNEL_COLUMNS).eq('company_id', companyId).maybeSingle(),
    client.from('wa_conversations').select('ai_paused').eq('id', conversationId).eq('company_id', companyId).maybeSingle(),
    client.from('companies').select('name').eq('id', companyId).maybeSingle(),
  ]);
  if (!conv) return { replied: null, notice: 'Conversa não encontrada.' };
  const settings: ChannelSettings = normalizeChannel(ch as Partial<ChannelSettings> | null);

  // Stores the reply once (external_id ai:<inbound id>). On an idempotent
  // retry the already-stored reply is returned so delivery can resume without
  // ever generating or sending a second answer.
  const say = async (body: string): Promise<{ messageId: string; body: string } | null> => {
    const stored = body.slice(0, 4000);
    const { data, error } = await client.from('wa_messages').insert({
      company_id: companyId, conversation_id: conversationId, direction: 'out', sender: 'ai',
      body: stored, external_id: `ai:${inbound.id}`,
      ...(official ? { delivery_status: 'pendente', delivery_updated_at: new Date().toISOString() } : {}),
    }).select('id,body');
    if (error && error.code !== '23505') return null;
    await client.from('wa_conversations').update({ last_message_at: new Date().toISOString() })
      .eq('id', conversationId).eq('company_id', companyId);
    const row = Array.isArray(data) ? data[0] : data;
    if (row?.id) return { messageId: row.id as string, body: (row.body as string) ?? stored };
    const { data: existing } = await client.from('wa_messages').select('id,body')
      .eq('company_id', companyId).eq('external_id', `ai:${inbound.id}`).maybeSingle();
    return existing ? { messageId: existing.id, body: existing.body } : null;
  };
  const outcome = (replied: 'ai' | 'quick', stored: { messageId: string; body: string }, notice?: string): AttendantOutcome =>
    official
      ? { replied, replyMessageId: stored.messageId, replyBody: stored.body, ...(notice ? { notice } : {}) }
      : { replied, ...(notice ? { notice } : {}) };

  const hasAccess = deps.hasAccess ? await deps.hasAccess() : await hasAthenaAccess(client);
  const silent = silenceReason(settings, !!conv.ai_paused, hasAccess, channel);
  if (silent) return { replied: null, notice: silent };

  const quick = quickReply(inbound.body, settings);
  if (quick) {
    const stored = await say(quick);
    if (!stored) return { replied: null, notice: 'Não foi possível registrar a resposta automática.' };
    if (wantsHuman(inbound.body)) {
      await client.from('wa_conversations').update({ ai_paused: true }).eq('id', conversationId).eq('company_id', companyId);
      return outcome('quick', stored, 'Encaminhado para a equipe: a Athena foi pausada nesta conversa.');
    }
    return outcome('quick', stored);
  }

  // Honest fallback: without a server key there is no AI reply and no quota reservation.
  if (!aiConfigured()) return { replied: null, notice: official ? AI_NOT_CONFIGURED_OFFICIAL_NOTICE : AI_NOT_CONFIGURED_NOTICE };

  const { data: history } = await client.from('wa_messages').select('direction, sender, body')
    .eq('company_id', companyId).eq('conversation_id', conversationId)
    .order('created_at', { ascending: false }).limit(12);
  const turns = buildContext(((history ?? []) as StoredMessage[]).reverse());
  if (!turns.length) return { replied: null };
  // The inbound message id doubles as the reservation key: a repeated delivery never costs a second interaction.
  const r = await askAi(client, userId, inbound.id, 'A ATHENA',
    buildSystemPrompt(company?.name ?? 'sua empresa', settings), turns, undefined, 'athena');
  if (!r.ok) return { replied: null, notice: r.error };
  const stored = await say(r.reply);
  if (!stored) return { replied: null, notice: 'A Athena respondeu, mas não foi possível registrar a resposta.' };
  return outcome('ai', stored);
}

export async function simulateInboundCore(
  client: Db, userId: string,
  data: { waId: string; name?: string | undefined; body: string; externalId: string },
  deps: AttendantDeps = {},
): Promise<SimulateOutcome> {
  const companyId = await companyOf(client);
  const res = await ingestInbound(client, companyId, {
    waId: data.waId.replace(/^\+/, ''), name: data.name?.trim() || null,
    body: data.body, externalId: `sim:${data.externalId}`,
  });
  if (res.duplicate) {
    // Resolve the existing conversation so the UI can open it; never answer twice.
    const { data: existing } = await client.from('wa_messages').select('conversation_id')
      .eq('company_id', companyId).eq('external_id', `sim:${data.externalId}`).maybeSingle();
    return { duplicate: true, replied: null, conversationId: existing?.conversation_id ?? null, notice: 'Mensagem repetida ignorada; ela já estava na caixa de entrada.' };
  }
  const outcome = await attendConversation(client, userId, companyId, res.conversationId, { id: res.messageId, body: data.body }, deps);
  return { duplicate: false, conversationId: res.conversationId, ...outcome };
}

export type HumanReplyDelivery = { delivered: boolean; notice: string };
export type HumanReplyDeps = {
  /** Official delivery injected by the server function when the channel is active. */
  deliver?: (args: { companyId: string; conversationId: string; messageId: string; body: string }) => Promise<HumanReplyDelivery>;
};

export async function sendHumanReplyCore(
  client: Db, conversationId: string, body: string, deps: HumanReplyDeps = {},
): Promise<{ ok: true; delivered: boolean; notice: string }> {
  const { data: conv, error } = await client.from('wa_conversations').select('company_id').eq('id', conversationId).maybeSingle();
  if (error || !conv) throw new Error('Conversa não encontrada.');
  const stored = body.slice(0, 4000);
  const { data, error: e2 } = await client.from('wa_messages').insert({
    company_id: conv.company_id, conversation_id: conversationId, direction: 'out', sender: 'human', body: stored,
    ...(deps.deliver ? { delivery_status: 'pendente', delivery_updated_at: new Date().toISOString() } : {}),
  }).select('id');
  if (e2) throw new Error('Não foi possível salvar a resposta.');
  await client.from('wa_conversations').update({ ai_paused: true, last_message_at: new Date().toISOString() }).eq('id', conversationId);
  if (!deps.deliver) {
    return { ok: true, delivered: false, notice: 'Resposta registrada no simulador. Ela ainda não foi enviada pelo WhatsApp real.' };
  }
  const row = Array.isArray(data) ? data[0] : data;
  if (!row?.id) return { ok: true, delivered: false, notice: 'Resposta registrada, mas não foi possível enviá-la pelo WhatsApp oficial.' };
  const delivery = await deps.deliver({
    companyId: conv.company_id, conversationId, messageId: row.id as string, body: stored,
  });
  return { ok: true, delivered: delivery.delivered, notice: delivery.notice };
}

/** Assume (pause Athena) or hand back (resume) a conversation; RLS scopes it to company members. */
export async function setConversationAiPausedCore(client: Db, conversationId: string, paused: boolean) {
  const { data, error } = await client.from('wa_conversations')
    .update({ ai_paused: paused }).eq('id', conversationId).select('id, ai_paused').maybeSingle();
  if (error || !data) throw new Error('Conversa não encontrada.');
  return { ok: true, aiPaused: data.ai_paused };
}

export async function simulatorStatusCore(client: Db, deps: AttendantDeps = {}) {
  const aiConfigured = deps.aiConfigured ?? geminiConfigured;
  return { aiConfigured: aiConfigured(), hasAthena: await hasAthenaAccess(client) };
}
