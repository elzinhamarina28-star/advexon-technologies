import { createServerFn } from '@tanstack/react-start';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import { conversationAiSchema, humanReplySchema, simulateSchema } from './attendant-rules';
import {
  sendHumanReplyCore, setConversationAiPausedCore, simulateInboundCore, simulatorStatusCore,
  type SimulateOutcome,
} from './attendant.server';

type Db = SupabaseClient<Database>;
export type { AttendantOutcome, SimulateOutcome } from './attendant.server';

/** Simulator entry point: an authorized company member tests Athena as if they were a customer. */
export const simulateInbound = createServerFn({ method: 'POST' })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => simulateSchema.parse(d))
  .handler(async ({ data, context }): Promise<SimulateOutcome> =>
    simulateInboundCore(context.supabase as Db, context.userId, data));

export const sendHumanReply = createServerFn({ method: 'POST' })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => humanReplySchema.parse(d))
  .handler(async ({ data, context }) =>
    sendHumanReplyCore(context.supabase as Db, data.conversationId, data.body));

/** Assume the conversation (pause Athena) or hand it back to her. */
export const setConversationAiPaused = createServerFn({ method: 'POST' })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => conversationAiSchema.parse(d))
  .handler(async ({ data, context }) =>
    setConversationAiPausedCore(context.supabase as Db, data.conversationId, data.paused));

/** Honest configuration state for the UI: booleans only, never secrets. */
export const getSimulatorStatus = createServerFn({ method: 'GET' })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => simulatorStatusCore(context.supabase as Db));
