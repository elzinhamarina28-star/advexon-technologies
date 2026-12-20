import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { ATHENA_MAX_CHARS, ATHENA_MAX_MESSAGES, ATHENA_MODEL, ATHENA_SYSTEM_PROMPT } from './persona';
import { type AgentReply } from '../shared/gemini';
import { meteredGemini } from '../shared/metered-gemini';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import { canUseAgent, parseSubscription } from '../client-app/entitlements';

const schema = z.object({
  requestId: z.string().uuid(),
  messages: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().trim().min(1).max(ATHENA_MAX_CHARS) })).min(1).max(ATHENA_MAX_MESSAGES),
});

export type AthenaReply = AgentReply;

export const askAthena = createServerFn({ method: 'POST' })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => schema.parse(data))
  .handler(async ({ data, context }): Promise<AthenaReply> => {
    const { data: sub, error } = await context.supabase.rpc('get_effective_subscription');
    if (error) return { ok: false, error: 'Não foi possível verificar sua assinatura.' };
    if (!canUseAgent(parseSubscription(sub), 'athena')) return { ok: false, error: 'ATHENA está disponível nos planos START, GROWTH e PRO com acesso ativo.' };
    return meteredGemini(context.supabase, context.userId, data.requestId, 'A ATHENA', ATHENA_SYSTEM_PROMPT, data.messages, ATHENA_MODEL, 'athena');
  });
