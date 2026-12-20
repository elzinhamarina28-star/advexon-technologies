// Embedded Signup completion/disconnection (server-only, unit tested with
// fakes). The browser only supplies the short-lived code, the asset ids from
// Meta's session event and the owner's 2-step PIN. The channel becomes
// 'ativo' only after token exchange, scope/app inspection, phone↔WABA
// ownership, webhook subscription and number registration all succeed.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';
import { canUse, parseSubscription } from '../client-app/entitlements';
import type { CompleteConnectionInput } from './attendant-rules';
import {
  embeddedSignupConfigured, exchangeEmbeddedSignupCode, getPhoneNumber, inspectToken,
  metaConfig, registerPhoneNumber, subscribeWabaWebhooks, unsubscribeWabaWebhooks,
  wabaOwnsPhone, MetaGraphError, type GraphDeps, type MetaConfig,
} from './meta-graph.server';
import { decryptToken, encryptToken } from './token-crypto.server';

type Db = SupabaseClient<Database>;
export type ConnectionStatus = {
  configured: boolean;
  isOwner: boolean;
  planEligible: boolean;
  status: string;
  displayPhone: string | null;
  connectionError: string | null;
};
export type EmbeddedDeps = GraphDeps & {
  config?: MetaConfig;
  env?: Record<string, string | undefined>;
  exchangeCode?: typeof exchangeEmbeddedSignupCode;
  inspect?: typeof inspectToken;
  phoneInfo?: typeof getPhoneNumber;
  ownsPhone?: typeof wabaOwnsPhone;
  subscribe?: typeof subscribeWabaWebhooks;
  unsubscribe?: typeof unsubscribeWabaWebhooks;
  register?: typeof registerPhoneNumber;
};

async function companyAndRole(member: Db, userId: string) {
  const { data: companyId, error } = await member.rpc('my_company_id');
  if (error || !companyId) throw new Error('Não foi possível identificar sua empresa.');
  const { data: membership } = await member.from('company_members').select('role')
    .eq('company_id', companyId as string).eq('user_id', userId).maybeSingle();
  return { companyId: companyId as string, isOwner: membership?.role === 'owner' };
}

async function planEligible(member: Db): Promise<boolean> {
  try {
    const { data, error } = await member.rpc('get_effective_subscription');
    if (error) return false;
    return canUse(parseSubscription(data), 'whatsapp:attendant');
  } catch { return false; }
}

export async function connectionStatusCore(
  member: Db, userId: string, deps: EmbeddedDeps = {},
): Promise<ConnectionStatus> {
  const cfg = deps.config ?? metaConfig(deps.env);
  const { companyId, isOwner } = await companyAndRole(member, userId);
  const [channelRes, eligible] = await Promise.all([
    member.from('wa_channels')
      .select('status,display_phone,connection_error')
      .eq('company_id', companyId).maybeSingle(),
    planEligible(member),
  ]);
  // Before migration 0013 the error column is absent: fall back to the
  // pre-existing columns instead of hiding the channel state.
  const channel = channelRes.error
    ? (await member.from('wa_channels').select('status,display_phone')
        .eq('company_id', companyId).maybeSingle()).data
    : channelRes.data;
  return {
    configured: embeddedSignupConfigured(cfg),
    isOwner,
    planEligible: eligible,
    status: channel?.status ?? 'simulado',
    displayPhone: channel?.display_phone ?? null,
    connectionError: (channel as { connection_error?: string | null } | null)?.connection_error ?? null,
  };
}

const CHANNEL_SETTINGS = 'ai_enabled,prompt,business_hours,business_address,knowledge_base,handoff_message';

export async function completeConnectionCore(
  member: Db, admin: Db, userId: string, input: CompleteConnectionInput,
  deps: EmbeddedDeps = {},
): Promise<{ status: 'ativo'; displayPhone: string | null; notice: string }> {
  const cfg = deps.config ?? metaConfig(deps.env);
  if (!embeddedSignupConfigured(cfg)) {
    throw new Error('A conexão oficial do WhatsApp ainda está em configuração na ADVEXON. O simulador continua disponível.');
  }
  const { companyId, isOwner } = await companyAndRole(member, userId);
  if (!isOwner) throw new Error('Somente o proprietário da empresa pode conectar o WhatsApp oficial.');
  if (!(await planEligible(member))) {
    throw new Error('O WhatsApp oficial está disponível nos planos GROWTH e PRO com acesso ativo.');
  }
  // The number/WABA cannot belong to another company (unique indexes back this).
  const { data: phoneOwner } = await admin.from('wa_channels').select('company_id')
    .eq('phone_number_id', input.phoneNumberId).maybeSingle();
  const { data: wabaOwner } = await admin.from('wa_channels').select('company_id')
    .eq('waba_id', input.wabaId).maybeSingle();
  if ((phoneOwner && phoneOwner.company_id !== companyId) || (wabaOwner && wabaOwner.company_id !== companyId)) {
    throw new Error('Este número já está conectado a outra empresa. Desconecte lá antes de conectar aqui.');
  }

  const exchange = deps.exchangeCode ?? exchangeEmbeddedSignupCode;
  const { accessToken, expiresAt } = await exchange(cfg, input.code, deps);
  const inspect = deps.inspect ?? inspectToken;
  const inspection = await inspect(cfg, accessToken, deps);
  if (!inspection.valid || inspection.appId !== cfg.appId) {
    throw new Error('A Meta não validou o token desta conexão. Tente conectar novamente.');
  }
  const required = ['whatsapp_business_messaging', 'whatsapp_business_management'];
  if (inspection.scopes.length && !required.every(scope => inspection.scopes.includes(scope))) {
    throw new Error('A conexão não trouxe as permissões de WhatsApp necessárias. Conclua o fluxo da Meta concedendo o acesso ao número.');
  }
  const owns = deps.ownsPhone ?? wabaOwnsPhone;
  if (!(await owns(cfg, accessToken, input.wabaId, input.phoneNumberId, deps))) {
    throw new Error('O número informado não pertence à conta do WhatsApp retornada pela Meta.');
  }
  const phoneInfo = deps.phoneInfo ?? getPhoneNumber;
  const phone = await phoneInfo(cfg, accessToken, input.phoneNumberId, deps);

  // Persist as 'pendente' with the encrypted token before the remaining Meta
  // steps, so a failure is visible/retryable and never looks connected.
  const { data: existing } = await admin.from('wa_channels').select(CHANNEL_SETTINGS)
    .eq('company_id', companyId).maybeSingle();
  const settings = (existing ?? {}) as Record<string, unknown>;
  const base = {
    company_id: companyId,
    ai_enabled: settings['ai_enabled'] ?? true,
    prompt: settings['prompt'] ?? '',
    business_hours: settings['business_hours'] ?? '',
    business_address: settings['business_address'] ?? '',
    knowledge_base: settings['knowledge_base'] ?? '',
    handoff_message: settings['handoff_message'] ?? 'Vou chamar uma pessoa da equipe para continuar seu atendimento.',
    phone_number_id: input.phoneNumberId,
    waba_id: input.wabaId,
    display_phone: phone.displayPhone,
    access_token_ciphertext: encryptToken(accessToken, deps.env),
    token_expires_at: inspection.expiresAt ?? expiresAt,
    connection_error: null,
    disconnected_at: null,
    updated_at: new Date().toISOString(),
  };
  const { error: saveError } = await admin.from('wa_channels')
    .upsert({ ...base, status: 'pendente' } as never, { onConflict: 'company_id' });
  if (saveError) {
    throw new Error('Não foi possível guardar a conexão. Verifique se a atualização do banco (migração 0013) foi aplicada.');
  }

  try {
    const subscribe = deps.subscribe ?? subscribeWabaWebhooks;
    await subscribe(cfg, accessToken, input.wabaId, deps);
    const register = deps.register ?? registerPhoneNumber;
    await register(cfg, accessToken, input.phoneNumberId, input.pin, deps);
    const verified = await phoneInfo(cfg, accessToken, input.phoneNumberId, deps);
    if (verified.status && verified.status !== 'CONNECTED') {
      throw new MetaGraphError('invalid', `O número ainda não está conectado na Meta (estado: ${verified.status}). Conclua a verificação do número e tente novamente.`);
    }
    const { error } = await admin.from('wa_channels').update({
      status: 'ativo', display_phone: verified.displayPhone ?? phone.displayPhone,
      connection_error: null, connected_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    } as never).eq('company_id', companyId);
    if (error) throw new Error('A Meta confirmou a conexão, mas não foi possível ativá-la aqui. Tente reconectar.');
    return {
      status: 'ativo',
      displayPhone: verified.displayPhone ?? phone.displayPhone,
      notice: 'WhatsApp oficial conectado e verificado na Meta.',
    };
  } catch (error) {
    const summary = error instanceof MetaGraphError ? error.summary()
      : error instanceof Error ? error.message.slice(0, 500)
        : 'Falha ao concluir a conexão com a Meta.';
    await admin.from('wa_channels').update({
      status: 'erro', connection_error: summary, updated_at: new Date().toISOString(),
    } as never).eq('company_id', companyId);
    throw new Error(summary);
  }
}

export async function disconnectConnectionCore(
  member: Db, admin: Db, userId: string, deps: EmbeddedDeps = {},
): Promise<{ status: 'desconectado'; notice: string }> {
  const cfg = deps.config ?? metaConfig(deps.env);
  const { companyId, isOwner } = await companyAndRole(member, userId);
  if (!isOwner) throw new Error('Somente o proprietário da empresa pode desconectar o WhatsApp oficial.');
  const { data: channel } = await admin.from('wa_channels')
    .select('status,waba_id,access_token_ciphertext').eq('company_id', companyId).maybeSingle();
  let unsubscribeFailed = false;
  if (channel?.waba_id && channel.access_token_ciphertext) {
    try {
      const token = decryptToken(channel.access_token_ciphertext, deps.env);
      const unsubscribe = deps.unsubscribe ?? unsubscribeWabaWebhooks;
      await unsubscribe(cfg, token, channel.waba_id, deps);
    } catch { unsubscribeFailed = true; }
  }
  // Local revocation always happens: token and identifiers are erased, so the
  // webhook ignores the number and another company may connect it later. The
  // number itself stays registered in Meta (no deregister call here).
  const { error } = await admin.from('wa_channels').update({
    status: 'desconectado', phone_number_id: null, waba_id: null, display_phone: null,
    access_token_ciphertext: null, token_expires_at: null, connected_at: null,
    disconnected_at: new Date().toISOString(),
    connection_error: unsubscribeFailed
      ? 'Desconectado aqui, mas a Meta não confirmou o cancelamento da inscrição do webhook.'
      : null,
    updated_at: new Date().toISOString(),
  } as never).eq('company_id', companyId);
  if (error) throw new Error('Não foi possível desconectar. Verifique se a atualização do banco (migração 0013) foi aplicada.');
  return {
    status: 'desconectado',
    notice: unsubscribeFailed
      ? 'WhatsApp desconectado aqui e token apagado. A Meta não confirmou o cancelamento do webhook; o número continua registrado lá.'
      : 'WhatsApp oficial desconectado e token apagado. O simulador continua disponível.',
  };
}
