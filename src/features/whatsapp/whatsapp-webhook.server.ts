// Official WhatsApp webhook (Meta). Disabled until WHATSAPP_VERIFY_TOKEN and
// META_APP_SECRET are configured on the server. The POST verifies the HMAC
// signature over the original bytes before any service-role access, routes by
// phone_number_id to the owning company only, ingests idempotently, runs the
// same Athena attendant as the simulator (gated on GROWTH/PRO) and delivers
// the reply through the Graph API sender. Unknown/inactive numbers are
// acknowledged and ignored: no tenant fallback, no data leak.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';
import { meteredGeminiForWhatsApp } from '../shared/metered-gemini';
import { attendConversation, type AttendantDeps } from './attendant.server';
import { ingestEcho, ingestInbound } from './ingest';
import { deliverOfficialReply, type OfficialChannel, type SenderDeps } from './sender.server';
import { parseWhatsAppPayload, type InboundEvent, type StatusEvent } from './whatsapp-payload';

type Db = SupabaseClient<Database>;
export const MAX_WEBHOOK_BYTES = 512 * 1024;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
}

export function verifyWhatsAppSignature(rawBody: string | Buffer, signature: string | null, appSecret: string): boolean {
  if (!signature || !signature.startsWith('sha256=')) return false;
  const supplied = signature.slice(7);
  if (!/^[a-f0-9]{64}$/i.test(supplied)) return false;
  const expected = createHmac('sha256', appSecret)
    .update(typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : rawBody).digest();
  const actual = Buffer.from(supplied, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function tokenEquals(supplied: string | null, expected: string): boolean {
  if (!supplied) return false;
  const a = createHash('sha256').update(supplied).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

export function verifyWhatsAppChallenge(request: Request, verifyToken: string | undefined): Response {
  if (!verifyToken?.trim()) return json({ error: 'Webhook WhatsApp ainda não configurado.' }, 503);
  const url = new URL(request.url);
  const mode = url.searchParams.get('hub.mode');
  const token = url.searchParams.get('hub.verify_token');
  const challenge = url.searchParams.get('hub.challenge');
  if (mode === 'subscribe' && tokenEquals(token, verifyToken.trim()) && challenge && challenge.length <= 512) {
    return new Response(challenge, { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
  }
  return json({ error: 'Verificação do webhook recusada.' }, 403);
}

export type WebhookDeps = {
  env?: Record<string, string | undefined>;
  db?: Db;
  attendant?: AttendantDeps;
  sender?: SenderDeps;
  deliver?: typeof deliverOfficialReply;
  /** Company plan check override for tests; default uses migration 0013 RPC. */
  companyAccess?: (db: Db, companyId: string) => Promise<{ allowed: boolean; ownerUserId: string | null }>;
};

async function defaultCompanyAccess(db: Db, companyId: string) {
  try {
    const { data, error } = await db.rpc('company_whatsapp_access', { _company: companyId });
    if (error || !data || typeof data !== 'object' || Array.isArray(data)) return { allowed: false, ownerUserId: null };
    const row = data as Record<string, unknown>;
    return {
      allowed: row['allowed'] === true,
      ownerUserId: typeof row['owner_user_id'] === 'string' ? row['owner_user_id'] : null,
    };
  } catch { return { allowed: false, ownerUserId: null }; }
}

const STATUS_RANK: Record<string, number> = { pendente: 0, enviando: 0, sem_envio: 0, falhou: 1, enviado: 2, entregue: 3, lido: 4 };

async function applyStatus(db: Db, companyId: string, event: StatusEvent): Promise<void> {
  const { data: message } = await db.from('wa_messages')
    .select('id,delivery_status')
    .eq('company_id', companyId).eq('provider_message_id', event.providerMessageId).maybeSingle();
  const target = message ?? (await db.from('wa_messages')
    .select('id,delivery_status')
    .eq('company_id', companyId).eq('external_id', event.providerMessageId).maybeSingle()).data;
  if (!target) return;
  const currentRank = STATUS_RANK[target.delivery_status ?? ''] ?? 0;
  const nextRank = STATUS_RANK[event.status] ?? 0;
  // Never regress (read -> delivered); a failure after acceptance still counts.
  if (nextRank < currentRank && event.status !== 'falhou') return;
  await db.from('wa_messages').update({
    delivery_status: event.status,
    delivery_error: event.errorSummary,
    delivery_updated_at: event.occurredAt ?? new Date().toISOString(),
  } as never).eq('id', target.id).eq('company_id', companyId);
}

export async function receiveWhatsAppWebhook(request: Request, deps: WebhookDeps = {}): Promise<Response> {
  const env = deps.env ?? process.env;
  const appSecret = env['META_APP_SECRET']?.trim();
  if (!appSecret) return json({ error: 'Webhook WhatsApp está desativado: falta configurar o segredo da aplicação.' }, 503);

  const declared = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > MAX_WEBHOOK_BYTES) return json({ error: 'Evento muito grande.' }, 413);
  const rawBody = Buffer.from(await request.arrayBuffer());
  if (rawBody.length > MAX_WEBHOOK_BYTES) return json({ error: 'Evento muito grande.' }, 413);
  if (!verifyWhatsAppSignature(rawBody, request.headers.get('x-hub-signature-256'), appSecret)) {
    return json({ error: 'Assinatura inválida.' }, 401);
  }
  let payload: unknown;
  try { payload = JSON.parse(rawBody.toString('utf8')); } catch { return json({ error: 'JSON inválido.' }, 400); }
  const root = payload as { object?: unknown; entry?: unknown };
  if (!root || typeof root !== 'object' || root.object !== 'whatsapp_business_account' || !Array.isArray(root.entry)) {
    return json({ error: 'Evento WhatsApp inválido.' }, 400);
  }

  // Only instantiate a service-role client after the signature was verified.
  const db = deps.db ?? (await import('@/integrations/supabase/client.server')).supabaseAdmin as unknown as Db;
  const deliver = deps.deliver ?? deliverOfficialReply;
  const companyAccess = deps.companyAccess ?? defaultCompanyAccess;
  const events = parseWhatsAppPayload(payload);
  const channels = new Map<string, OfficialChannel | null>();
  let processed = 0;
  let retryableFailure = false;

  const channelFor = async (phoneNumberId: string): Promise<OfficialChannel | null | 'error'> => {
    if (channels.has(phoneNumberId)) return channels.get(phoneNumberId) ?? null;
    const { data, error } = await db.from('wa_channels')
      .select('company_id,status,phone_number_id,waba_id,access_token_ciphertext')
      .eq('phone_number_id', phoneNumberId).maybeSingle();
    if (error) {
      // Before migration 0013 the token column is absent: the official channel
      // cannot be active yet, so acknowledge without processing (fail safe).
      if (error.code === '42703' || error.code === 'PGRST204') { channels.set(phoneNumberId, null); return null; }
      return 'error';
    }
    const channel = data && data.status === 'ativo' ? (data as OfficialChannel) : null;
    channels.set(phoneNumberId, channel);
    return channel;
  };

  const attendAndDeliver = async (channel: OfficialChannel, event: InboundEvent, messageId: string, conversationId: string) => {
    if (!event.textLike) return; // media/reaction/etc.: registered for the team, no auto reply
    const access = await companyAccess(db, channel.company_id);
    const outcome = await attendConversation(
      db, access.ownerUserId ?? '', channel.company_id, conversationId,
      { id: messageId, body: event.body },
      {
        ...deps.attendant,
        channel: 'official',
        hasAccess: async () => access.allowed,
        askAi: deps.attendant?.askAi
          ?? ((_client, _userId, requestId, _name, prompt, messages) =>
            meteredGeminiForWhatsApp(db, channel.company_id, requestId, prompt, messages)),
      });
    if (outcome.replyMessageId && outcome.replyBody) {
      const delivery = await deliver(db, {
        channel, conversationId, messageId: outcome.replyMessageId,
        toWaId: event.fromWaId, body: outcome.replyBody,
      }, deps.sender);
      if (delivery.retryable) retryableFailure = true;
    }
  };

  for (const event of events) {
    const channel = await channelFor(event.phoneNumberId);
    if (channel === 'error') return json({ error: 'Falha ao consultar o canal.' }, 500);
    if (!channel) continue; // unknown/inactive number: ignore, never fall back to another tenant
    try {
      if (event.kind === 'status') {
        await applyStatus(db, channel.company_id, event);
        processed++;
      } else if (event.kind === 'echo') {
        await ingestEcho(db, channel.company_id, {
          toWaId: event.toWaId, body: event.body, externalId: event.externalId, occurredAt: event.occurredAt,
        });
        processed++;
      } else {
        const res = await ingestInbound(db, channel.company_id, {
          waId: event.fromWaId, name: event.contactName, body: event.body,
          externalId: event.externalId, occurredAt: event.occurredAt,
        });
        processed++;
        if (!res.duplicate) {
          await attendAndDeliver(channel, event, res.messageId, res.conversationId);
        } else {
          // Meta redelivery: resume an unfinished reply/delivery, never answer twice.
          const { data: existing } = await db.from('wa_messages').select('id,conversation_id')
            .eq('company_id', channel.company_id).eq('external_id', event.externalId).maybeSingle();
          if (existing) {
            const { data: storedReply } = await db.from('wa_messages')
              .select('id,body,delivery_status')
              .eq('company_id', channel.company_id).eq('external_id', `ai:${existing.id}`).maybeSingle();
            if (storedReply && ['pendente', 'falhou', 'sem_envio', 'enviando'].includes(storedReply.delivery_status ?? '')) {
              // Resume delivery of the already-stored reply (e.g. handoff
              // paused the AI after storing it); never generate a second one.
              const delivery = await deliver(db, {
                channel, conversationId: existing.conversation_id, messageId: storedReply.id,
                toWaId: event.fromWaId, body: storedReply.body,
              }, deps.sender);
              if (delivery.retryable) retryableFailure = true;
            } else if (!storedReply) {
              await attendAndDeliver(channel, event, existing.id, existing.conversation_id);
            }
          }
        }
      }
    } catch {
      // Ask Meta to redeliver; ingest/attendant/delivery are all idempotent.
      console.error('WhatsApp webhook processing failed');
      return json({ error: 'Falha ao processar evento.' }, 500);
    }
  }
  if (retryableFailure) return json({ error: 'Entrega pendente; reentregue o evento.' }, 500);
  return json({ ok: true, processed });
}
