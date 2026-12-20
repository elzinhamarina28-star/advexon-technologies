import { createServerFn } from '@tanstack/react-start';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import { completeConnectionSchema, conversationAiSchema, humanReplySchema, simulateSchema } from './attendant-rules';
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
  .handler(async ({ data, context }) => {
    const member = context.supabase as Db;
    // Official delivery only when this company's channel is really active;
    // otherwise the reply stays simulator-only and the notice says so.
    const { data: conv } = await member.from('wa_conversations')
      .select('company_id,contact_id').eq('id', data.conversationId).maybeSingle();
    if (!conv) return sendHumanReplyCore(member, data.conversationId, data.body);
    const { data: channel } = await member.from('wa_channels')
      .select('status').eq('company_id', conv.company_id).maybeSingle();
    if (channel?.status !== 'ativo') return sendHumanReplyCore(member, data.conversationId, data.body);
    const { data: contact } = await member.from('wa_contacts')
      .select('wa_id').eq('id', conv.contact_id).eq('company_id', conv.company_id).maybeSingle();
    if (!contact) return sendHumanReplyCore(member, data.conversationId, data.body);
    return sendHumanReplyCore(member, data.conversationId, data.body, {
      deliver: async ({ companyId, conversationId, messageId, body }) => {
        const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
        const admin = supabaseAdmin as unknown as Db;
        const { data: official } = await admin.from('wa_channels')
          .select('company_id,status,phone_number_id,waba_id,access_token_ciphertext')
          .eq('company_id', companyId).maybeSingle();
        if (!official || official.status !== 'ativo') {
          return { delivered: false, notice: 'Resposta registrada, mas o canal oficial não está ativo; nada foi enviado.' };
        }
        const { deliverOfficialReply } = await import('./sender.server');
        const outcome = await deliverOfficialReply(admin, {
          channel: official, conversationId, messageId, toWaId: contact.wa_id, body,
        });
        return { delivered: outcome.state === 'enviado' || outcome.state === 'ja_enviado', notice: outcome.notice };
      },
    });
  });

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

/** Embedded Signup state for the settings UI (no token/secret ever returned). */
export const getWhatsAppConnectionStatus = createServerFn({ method: 'GET' })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { connectionStatusCore } = await import('./embedded-signup.server');
    return connectionStatusCore(context.supabase as Db, context.userId);
  });

/** Completes Embedded Signup: code + ids + PIN in, verified channel out. */
export const completeWhatsAppConnection = createServerFn({ method: 'POST' })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => completeConnectionSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
    const { completeConnectionCore } = await import('./embedded-signup.server');
    return completeConnectionCore(
      context.supabase as Db, supabaseAdmin as unknown as Db, context.userId, data);
  });

/** Revokes the official connection locally and unsubscribes the webhook. */
export const disconnectWhatsApp = createServerFn({ method: 'POST' })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
    const { disconnectConnectionCore } = await import('./embedded-signup.server');
    return disconnectConnectionCore(
      context.supabase as Db, supabaseAdmin as unknown as Db, context.userId);
  });
