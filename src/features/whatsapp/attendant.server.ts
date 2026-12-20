// Server-side Athena attendant core for the simulator (unit tested with a fake client).
// The simulated inbound message enters through the same ingest path the official
// WhatsApp webhook uses; only the reply transport differs (stored, never sent).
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
export type AttendantOutcome = { replied: 'ai' | 'quick' | null; notice?: string };
export type SimulateOutcome = AttendantOutcome & { duplicate: boolean; conversationId: string | null };

type AskAi = (client: Db, userId: string, requestId: string, name: string, prompt: string, messages: ChatMsg[], model?: string, agentId?: 'athena') => Promise<AgentReply>;
export type AttendantDeps = { askAi?: AskAi; aiConfigured?: () => boolean };

export const AI_NOT_CONFIGURED_NOTICE =
  'Mensagem registrada no simulador. A IA real ainda não está configurada no servidor, então a Athena não respondeu — respostas automáticas de horário, endereço e encaminhamento para humano continuam funcionando com os dados cadastrados.';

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
  // select('*') keeps working before migration 0012 adds address/knowledge columns.
  const [{ data: ch }, { data: conv }, { data: company }] = await Promise.all([
    client.from('wa_channels').select('*').eq('company_id', companyId).maybeSingle(),
    client.from('wa_conversations').select('ai_paused').eq('id', conversationId).eq('company_id', companyId).maybeSingle(),
    client.from('companies').select('name').eq('id', companyId).maybeSingle(),
  ]);
  if (!conv) return { replied: null, notice: 'Conversa não encontrada.' };
  const settings: ChannelSettings = normalizeChannel(ch as Partial<ChannelSettings> | null);
  const say = async (body: string): Promise<boolean> => {
    const { error } = await client.from('wa_messages').insert({
      company_id: companyId, conversation_id: conversationId, direction: 'out', sender: 'ai',
      body: body.slice(0, 4000), external_id: `ai:${inbound.id}`,
    });
    if (error && error.code !== '23505') return false; // 23505 = reply already stored (idempotent retry)
    await client.from('wa_conversations').update({ last_message_at: new Date().toISOString() })
      .eq('id', conversationId).eq('company_id', companyId);
    return true;
  };

  const silent = silenceReason(settings, !!conv.ai_paused, await hasAthenaAccess(client));
  if (silent) return { replied: null, notice: silent };

  const quick = quickReply(inbound.body, settings);
  if (quick) {
    if (!(await say(quick))) return { replied: null, notice: 'Não foi possível registrar a resposta automática.' };
    if (wantsHuman(inbound.body)) {
      await client.from('wa_conversations').update({ ai_paused: true }).eq('id', conversationId).eq('company_id', companyId);
      return { replied: 'quick', notice: 'Encaminhado para a equipe: a Athena foi pausada nesta conversa.' };
    }
    return { replied: 'quick' };
  }

  // Honest fallback: without a server key there is no AI reply and no quota reservation.
  if (!aiConfigured()) return { replied: null, notice: AI_NOT_CONFIGURED_NOTICE };

  const { data: history } = await client.from('wa_messages').select('direction, sender, body')
    .eq('company_id', companyId).eq('conversation_id', conversationId)
    .order('created_at', { ascending: false }).limit(12);
  const turns = buildContext(((history ?? []) as StoredMessage[]).reverse());
  if (!turns.length) return { replied: null };
  // The inbound message id doubles as the reservation key: a repeated delivery never costs a second interaction.
  const r = await askAi(client, userId, inbound.id, 'A ATHENA',
    buildSystemPrompt(company?.name ?? 'sua empresa', settings), turns, undefined, 'athena');
  if (!r.ok) return { replied: null, notice: r.error };
  if (!(await say(r.reply))) return { replied: null, notice: 'A Athena respondeu, mas não foi possível registrar a resposta.' };
  return { replied: 'ai' };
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

export async function sendHumanReplyCore(client: Db, conversationId: string, body: string) {
  const { data: conv, error } = await client.from('wa_conversations').select('company_id').eq('id', conversationId).maybeSingle();
  if (error || !conv) throw new Error('Conversa não encontrada.');
  // Simulated channel: the reply is stored only. Real delivery requires the official Meta connection.
  const { error: e2 } = await client.from('wa_messages').insert({
    company_id: conv.company_id, conversation_id: conversationId, direction: 'out', sender: 'human', body: body.slice(0, 4000),
  });
  if (e2) throw new Error('Não foi possível salvar a resposta.');
  await client.from('wa_conversations').update({ ai_paused: true, last_message_at: new Date().toISOString() }).eq('id', conversationId);
  return { ok: true };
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
