import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';
import { callGemini, geminiConfigured, type AgentReply, type ChatMsg } from './gemini';

export type MeteredAgentId = 'athena' | 'ethan' | 'follow-up';

/**
 * Company-metered Gemini call. Order matters:
 * 1. Without a server key nothing is reserved and no reply is faked.
 * 2. The atomic database reservation (company quota + agent matrix + idempotency
 *    by requestId) happens before any provider call; exhausted quota never calls Gemini.
 * 3. A repeated requestId replays the stored reply without a new call or count.
 * 4. Failures are recorded as 'failed', which releases the reservation (only
 *    'pending'/'completed' count); a stuck 'pending' expires in the database after 2 min.
 */
type ReserveResult = { data: Record<string, unknown> | null; error: unknown };
type ReserveFn = (requestId: string, hash: string) => Promise<ReserveResult>;

async function metered(
  reserve: ReserveFn, finalizeUserId: () => string | null, requestId: string, name: string,
  prompt: string, messages: ChatMsg[], model: string | undefined, agentId: MeteredAgentId,
): Promise<AgentReply> {
  if (!geminiConfigured()) {
    return { ok: false, code: 'not_configured', error: `${name}: o serviço de IA ainda não está configurado no servidor.` };
  }
  if (!messages.some(m => m.content.trim())) {
    return { ok: false, code: 'invalid_request', error: 'Escreva uma mensagem para continuar.' };
  }
  // Fingerprint binds the request to agent + company prompt + history, so the same
  // requestId can never replay another agent's or another company's reply.
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify({ agentId, prompt, messages })));
  const hash = Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
  const { data, error } = await reserve(requestId, hash);
  if (error || !data || typeof data !== 'object' || Array.isArray(data)) return { ok: false, error: 'Não foi possível verificar seu limite de uso.' };
  if (data['allowed'] !== true) {
    if (data['reason'] === 'completed' && typeof data['reply'] === 'string' && data['reply']) return { ok: true, reply: data['reply'] };
    return {
      ok: false,
      error: data['reason'] === 'limit' ? 'Sua empresa atingiu o limite mensal de interações do plano.'
        : data['reason'] === 'agent' ? 'Este agente não está incluído no plano da sua empresa.'
        : data['reason'] === 'pending' ? 'Esta solicitação já está sendo processada. Aguarde alguns instantes.'
        : data['reason'] === 'conflict' ? 'Esta solicitação já foi recebida com outro conteúdo. Envie uma nova mensagem.'
        : data['reason'] === 'access' ? 'Seu plano não está ativo para usar a IA. Verifique sua assinatura.'
        : 'Esta solicitação já foi recebida ou seu acesso não está disponível.',
    };
  }
  let result: AgentReply;
  try {
    result = await callGemini(name, prompt, messages, model);
  } catch {
    console.error('Gemini call threw unexpectedly');
    result = { ok: false, code: 'provider_unavailable', error: `${name} está indisponível no momento. Tente novamente.` };
  }
  const userId = finalizeUserId();
  if (!userId) return { ok: false, error: 'Não foi possível registrar esta resposta. Tente novamente mais tarde.' };
  const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
  const { data: saved, error: saveError } = await supabaseAdmin.from('ai_requests')
    .update({ status: result.ok ? 'completed' : 'failed', reply: result.ok ? result.reply : null })
    .eq('user_id', userId).eq('request_id', requestId).eq('status', 'pending')
    .select('request_id');
  if (saveError) return { ok: false, error: 'Não foi possível registrar esta resposta. Tente novamente mais tarde.' };
  if (!saved?.length) console.error('AI reservation finalize matched no pending row');
  return result;
}

export async function meteredGemini(
  client: SupabaseClient<Database>, userId: string, requestId: string, name: string,
  prompt: string, messages: ChatMsg[], model: string | undefined, agentId: MeteredAgentId,
): Promise<AgentReply> {
  return metered(
    async (key, hash) => {
      const { data, error } = await client.rpc('reserve_ai_interaction', { request_key: key, content_hash: hash, agent_id: agentId });
      return { data: data as Record<string, unknown> | null, error };
    },
    () => userId, requestId, name, prompt, messages, model, agentId);
}

/**
 * Official WhatsApp channel variant: no user session exists in the webhook, so
 * the service-role client reserves against the company (migration 0013,
 * GROWTH/PRO + same monthly quota/idempotency). The reservation row is owned
 * by the company owner returned by the database function.
 */
export async function meteredGeminiForWhatsApp(
  admin: SupabaseClient<Database>, companyId: string, requestId: string,
  prompt: string, messages: ChatMsg[],
): Promise<AgentReply> {
  let ownerUserId: string | null = null;
  return metered(
    async (key, hash) => {
      const { data, error } = await admin.rpc('reserve_whatsapp_ai_interaction',
        { _company: companyId, request_key: key, content_hash: hash });
      const row = data as Record<string, unknown> | null;
      if (row && typeof row['owner_user_id'] === 'string') ownerUserId = row['owner_user_id'];
      return { data: row, error };
    },
    () => ownerUserId, requestId, 'A ATHENA', prompt, messages, undefined, 'athena');
}
