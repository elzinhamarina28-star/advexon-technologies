import { z } from 'zod';

// Kiwify webhook contract (see docs/kiwify-webhook.md). The plan is selected
// ONLY by Product.product_id mapped in server configuration; names, prices,
// checkout links and any plan_id sent by the buyer are never trusted.
// Clicking a checkout never grants access: only an authenticated webhook
// event with a confirmed payment and a future access period activates a plan.

const id = z.union([z.string().trim().min(1).max(200), z.number().int().nonnegative()])
  .transform(value => String(value));
const planId = z.enum(['start', 'growth', 'pro']);
const optionalText = z.string().trim().max(80).nullish();

export const webhookSchema = z.object({
  order_id: id,
  webhook_event_type: z.string().trim().min(1).max(100),
  order_status: z.string().trim().max(50).nullish(),
  Customer: z.object({ email: z.string().trim().email().max(254) }),
  Product: z.object({ product_id: id }),
  // Kiwify sends subscription_id at the root and repeats the ID inside Subscription.
  subscription_id: id.nullish(),
  Subscription: z.object({
    id: id.nullish(),
    // Kept as free text: an unknown subscription status must not reject an
    // otherwise valid, authenticated event. It never grants access by itself.
    status: z.string().trim().max(50).nullish(),
    next_payment: optionalText,
    // Kept as a compatibility alias for older/alternate deliveries.
    next_payment_date: optionalText,
    customer_access: z.object({
      has_access: z.boolean().nullish(),
      active_period: z.boolean().nullish(),
      access_until: optionalText,
    }).nullish(),
    plan: z.object({
      id: id.nullish(),
      name: z.string().max(200).nullish(),
      frequency: z.string().max(80).nullish(),
      qty_charges: z.number().int().nonnegative().nullish(),
    }).nullish(),
  }).nullish(),
});

const events: Record<string, string> = {
  compra_aprovada: 'active', order_approved: 'active', subscription_renewed: 'active',
  compra_reembolsada: 'refunded', order_refunded: 'refunded', chargeback: 'refunded',
  subscription_canceled: 'canceled', subscription_late: 'past_due',
  boleto_gerado: 'pending', pix_gerado: 'pending', compra_recusada: 'pending',
};

export type KiwifyProductPlanConfig = {
  products: Record<string, 'start' | 'growth' | 'pro'>;
};

export type BillingCommand = {
  order_id: string; event_type: string; email: string; product_id: string;
  plan_id: 'start' | 'growth' | 'pro'; status: string;
  subscription_id: string | null; period_end: string | null;
  // Set when a paid approval arrived without a usable future access period:
  // the event is recorded as pending for review instead of granting
  // open-ended access or being silently dropped.
  pending_reason?: 'missing_period';
};

export type BillingOutcome = {
  processed?: boolean; duplicate?: boolean; applied?: boolean;
  pending_association?: boolean;
};

/** Error whose code decides the HTTP response without leaking payload data. */
export class KiwifyEventError extends Error {
  constructor(public code: 'unknown_product' | 'access_denied') { super(code); }
}

// The three ADVEXON plans have separate Kiwify products. Product.product_id
// selects START/GROWTH/PRO directly, avoiding dependence on a nested plan ID.
export function parseProductMap(raw: string): KiwifyProductPlanConfig {
  const parsed = z.object({
    products: z.record(z.string().trim().min(1).max(200), planId),
  }).parse(JSON.parse(raw));

  const mappedPlans = new Set(Object.values(parsed.products));
  for (const required of ['start', 'growth', 'pro'] as const) {
    if (!mappedPlans.has(required)) {
      throw new Error('Configuração precisa mapear START, GROWTH e PRO.');
    }
  }
  return parsed;
}

/**
 * Parses the access-period dates Kiwify may send. Accepted formats:
 * - ISO 8601 with timezone: 2027-01-01T12:00:00Z / -03:00 / -0300
 * - ISO 8601 without timezone: 2027-01-01T12:00:00 (or with a space)
 * - ISO date only: 2027-01-01
 * - Brazilian: 01/01/2027, 01/01/2027 12:00[:00], 01-01-2027 [12:00]
 * Naive values are read in America/Sao_Paulo (fixed UTC-3; Brazil has had no
 * daylight saving since 2019). Date-only values mean the end of that day in
 * Sao Paulo, so already-paid access is never cut short by a missing time.
 * Anything else (including impossible calendar dates) returns null and never
 * invents a period.
 */
export function parseKiwifyDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const value = raw.trim();
  const saoPauloOffsetMs = 3 * 60 * 60 * 1000;
  const build = (year: number, month: number, day: number, hour: number, minute: number, second: number, offsetMs: number) => {
    if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;
    const utc = Date.UTC(year, month - 1, day, hour, minute, second);
    const check = new Date(utc);
    // Reject impossible dates (e.g. 31/02) that Date.UTC would roll over.
    if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day
      || check.getUTCHours() !== hour || check.getUTCMinutes() !== minute || check.getUTCSeconds() !== second) return null;
    return new Date(utc + offsetMs).toISOString();
  };

  let match = value.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,6})?)?(Z|[+-]\d{2}:?\d{2})?$/i);
  if (match) {
    const [, y, mo, d, h, mi, s, zone] = match;
    let offsetMs = saoPauloOffsetMs;
    if (zone) {
      if (/^z$/i.test(zone)) offsetMs = 0;
      else {
        const sign = zone.startsWith('-') ? 1 : -1;
        const digits = zone.slice(1).replace(':', '');
        const zoneHours = Number(digits.slice(0, 2));
        const zoneMinutes = Number(digits.slice(2, 4));
        if (zoneHours > 14 || zoneMinutes > 59) return null;
        offsetMs = sign * (zoneHours * 60 + zoneMinutes) * 60 * 1000;
      }
    }
    return build(Number(y), Number(mo), Number(d), Number(h), Number(mi), Number(s ?? 0), offsetMs);
  }

  match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (match) return build(Number(match[1]), Number(match[2]), Number(match[3]), 23, 59, 59, saoPauloOffsetMs);

  match = value.match(/^(\d{2})[/-](\d{2})[/-](\d{4})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/);
  if (match) {
    const [, d, mo, y, h, mi, s] = match;
    const dateOnly = h === undefined;
    return build(Number(y), Number(mo), Number(d),
      dateOnly ? 23 : Number(h), dateOnly ? 59 : Number(mi), dateOnly ? 59 : Number(s ?? 0),
      saoPauloOffsetMs);
  }

  return null;
}

export function toBillingCommand(
  value: z.infer<typeof webhookSchema>,
  config: KiwifyProductPlanConfig,
  now = Date.now(),
): BillingCommand | null {
  const mappedStatus = events[value.webhook_event_type];
  if (!mappedStatus) return null;
  const orderStatus = value.order_status ?? '';
  // Kiwify can send subscription_canceled for a refund as well. Distinguish it
  // from an ordinary cancellation so refunded orders lose access immediately.
  const status = value.webhook_event_type === 'subscription_canceled' && orderStatus === 'refunded'
    ? 'refunded'
    : mappedStatus;

  const plan = config.products[value.Product.product_id];
  if (!plan) throw new KiwifyEventError('unknown_product');

  // Kiwify documents customer_access.access_until as the access expiry. It is
  // preferred over next_payment, which is the next charge / period boundary.
  // The first candidate that parses wins, so an empty/invalid access_until
  // never hides a valid next_payment.
  const candidates = [
    value.Subscription?.customer_access?.access_until,
    value.Subscription?.next_payment,
    value.Subscription?.next_payment_date,
  ];
  let periodEnd: string | null = null;
  for (const candidate of candidates) {
    periodEnd = parseKiwifyDate(candidate);
    if (periodEnd) break;
  }

  const command: BillingCommand = {
    order_id: value.order_id,
    event_type: value.webhook_event_type,
    email: value.Customer.email.toLowerCase(),
    product_id: value.Product.product_id,
    plan_id: plan,
    status,
    subscription_id: value.subscription_id ?? value.Subscription?.id ?? null,
    period_end: periodEnd,
  };

  if (status !== 'active') return command;

  // Approval/renewal events: only a confirmed payment activates the plan.
  if (orderStatus === 'refunded' || orderStatus === 'chargedback') {
    // The order state already says the money went back: revoke, never grant.
    return { ...command, status: 'refunded' };
  }
  if (orderStatus === 'waiting_payment' || orderStatus === 'refused') {
    // Not paid yet (or refused): record as pending, grant nothing.
    return { ...command, status: 'pending' };
  }
  if (orderStatus !== 'paid') throw new KiwifyEventError('access_denied');
  if (value.Subscription?.customer_access?.has_access === false) {
    // Provider explicitly says the customer has no access: contradiction that
    // needs review, never an activation.
    throw new KiwifyEventError('access_denied');
  }
  if (!periodEnd || Date.parse(periodEnd) <= now) {
    // Paid, but no usable future period (missing/invalid/past date). Record a
    // pending event for review/reprocessing; never grant open-ended access
    // and never guess a period the provider did not send.
    return { ...command, status: 'pending', pending_reason: 'missing_period' };
  }
  return command;
}

export type Processor = (command: BillingCommand) => Promise<BillingOutcome | void>;

export async function handleKiwify(
  request: Request,
  config: { token?: string | undefined; products?: string | undefined },
  process: Processor,
) {
  const reply = (status: number, message: string) => Response.json({ message }, { status, headers: { 'Cache-Control': 'no-store' } });
  // Fail closed before reading the body: without the token and a complete
  // product map nothing is authenticated, recorded or activated.
  if (!config.token || !config.products) return reply(503, 'Recebimento ainda não configurado.');
  let products: KiwifyProductPlanConfig;
  try { products = parseProductMap(config.products); } catch { return reply(503, 'Recebimento ainda não configurado.'); }
  if (!/^application\/json\s*(;|$)/i.test(request.headers.get('content-type') ?? '')) return reply(415, 'Envie JSON.');

  // Bound the actual streamed body, not only the untrusted Content-Length header.
  const reader = request.body?.getReader();
  if (!reader) return reply(400, 'Conteúdo inválido.');
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 65536) { await reader.cancel(); return reply(413, 'Conteúdo excede o limite.'); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }

  let payload: unknown;
  try { payload = JSON.parse(new TextDecoder().decode(bytes)); } catch { return reply(400, 'Conteúdo inválido.'); }
  // Kiwify signs deliveries with HMAC-SHA1 and sends the hex digest in ?signature=.
  // Its documented JSON example has no token field. Verify both the documented
  // re-serialized JSON and raw bytes to tolerate harmless whitespace differences.
  const signature = new URL(request.url).searchParams.get('signature')?.trim().toLowerCase();
  if (!signature || !/^[a-f0-9]{40}$/.test(signature)) return reply(401, 'Não autorizado.');

  const encoder = new TextEncoder();
  const hmacSha1 = async (message: string) => {
    const key = await crypto.subtle.importKey(
      'raw',
      encoder.encode(config.token!),
      { name: 'HMAC', hash: 'SHA-1' },
      false,
      ['sign'],
    );
    const result = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(message)));
    return Array.from(result, byte => byte.toString(16).padStart(2, '0')).join('');
  };
  const safeEqual = (expected: string, actual: string) => {
    let difference = expected.length ^ actual.length;
    const maxLength = Math.max(expected.length, actual.length);
    for (let index = 0; index < maxLength; index++) {
      difference |= (expected.charCodeAt(index) || 0) ^ (actual.charCodeAt(index) || 0);
    }
    return difference === 0;
  };
  const rawBody = new TextDecoder().decode(bytes);
  const normalizedBody = JSON.stringify(payload) ?? '';
  const [normalizedSignature, rawSignature] = await Promise.all([
    hmacSha1(normalizedBody),
    hmacSha1(rawBody),
  ]);
  const validNormalized = safeEqual(normalizedSignature, signature);
  const validRaw = safeEqual(rawSignature, signature);
  if (!(validNormalized || validRaw)) return reply(401, 'Não autorizado.');

  const parsed = webhookSchema.safeParse(payload);
  if (!parsed.success) return reply(400, 'Evento inválido.');

  let command: BillingCommand | null;
  try { command = toBillingCommand(parsed.data, products); } catch (error) {
    if (error instanceof KiwifyEventError && error.code === 'unknown_product') {
      return reply(422, 'Produto não configurado para recebimento.');
    }
    return reply(422, 'Evento requer revisão de configuração ou pagamento.');
  }
  if (!command) return reply(200, 'Evento ignorado.');

  let outcome: BillingOutcome | void;
  try { outcome = await process(command); } catch { return reply(503, 'Evento não processado. Tente novamente.'); }
  // Buyer has no confirmed account yet (or the e-mail is ambiguous): the event
  // was recorded as pending in the database and nothing was activated. Ask
  // Kiwify to redeliver so association succeeds once the account exists.
  // Pending-only events (Pix/boleto/refused) do not need redelivery.
  if (outcome?.pending_association && command.status !== 'pending') {
    return reply(503, 'Evento registrado aguardando associação de conta. Tente novamente.');
  }
  if (command.pending_reason === 'missing_period') {
    return reply(200, 'Evento registrado como pendente de vigência para revisão.');
  }
  return reply(200, 'Evento recebido.');
}
