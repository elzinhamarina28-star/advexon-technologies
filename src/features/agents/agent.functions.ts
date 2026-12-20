import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import { type AgentReply } from '../shared/gemini';
import { meteredGemini } from '../shared/metered-gemini';
import { canUseAgent, parseSubscription } from '../client-app/entitlements';
import { ETHAN_SYSTEM_PROMPT, FOLLOWUP_SYSTEM_PROMPT } from './personas';

const AGENTS = {
  ethan: { name: 'O ETHAN', prompt: ETHAN_SYSTEM_PROMPT, feature: 'agent:ethan' },
  'follow-up': { name: 'O FOLLOW-UP', prompt: FOLLOWUP_SYSTEM_PROMPT, feature: 'agent:follow-up' },
} as const;

const schema = z.object({
  requestId: z.string().uuid(),
  agentId: z.enum(['ethan', 'follow-up']),
  messages: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().trim().min(1).max(2000) })).min(1).max(30),
});

export const askAgent = createServerFn({ method: 'POST' })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => schema.parse(data))
  .handler(async ({ data, context }): Promise<AgentReply> => {
    const agent = AGENTS[data.agentId];
    // Entitlement is checked here, from the company's effective subscription (backend RPC).
    const { data: sub, error } = await context.supabase.rpc('get_effective_subscription');
    if (error) return { ok: false, error: 'Não foi possível verificar sua assinatura. Tente novamente.' };
    if (!canUseAgent(parseSubscription(sub), data.agentId)) return { ok: false, error: 'Este agente está disponível nos planos GROWTH e PRO com assinatura ativa.' };
    return meteredGemini(context.supabase, context.userId, data.requestId, agent.name, agent.prompt, data.messages, undefined, data.agentId);
  });
