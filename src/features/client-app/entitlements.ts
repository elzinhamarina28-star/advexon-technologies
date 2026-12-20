// Paid access is decided ONLY from backend effective subscription data, which is written exclusively by the
// server (future verified Kiwify webhook: checkout → webhook → validate → identify user → activate plan).
// Clicking a checkout button never grants access by itself.
export type EffectiveSubscription = { plan_id: string | null; status: string; current_period_end: string | null; internal_test?: boolean };
export type SubscriptionRow = EffectiveSubscription | null | undefined;

export function parseSubscription(value: unknown): EffectiveSubscription {
  if (!value || typeof value !== 'object' || !('plan_id' in value) || !('status' in value) || !('current_period_end' in value)
    || (value.plan_id !== null && typeof value.plan_id !== 'string') || typeof value.status !== 'string'
    || (value.current_period_end !== null && typeof value.current_period_end !== 'string')) throw new Error('Assinatura inválida.');
  return { plan_id: value.plan_id, status: value.status, current_period_end: value.current_period_end, internal_test: 'internal_test' in value && value.internal_test === true };
}

export const statusLabel: Record<string, string> = {
  inactive: 'Sem assinatura', pending: 'Pagamento pendente', active: 'Ativa', past_due: 'Pagamento em atraso',
  canceled: 'Cancelada', expired: 'Expirada', refunded: 'Reembolsada',
};

export function hasPaidAccess(sub: SubscriptionRow, now = new Date()) {
  if (!sub || !sub.plan_id) return false;
  // Canceled keeps access only until the already-paid period end (never open-ended).
  const live = sub.status === 'active' || (sub.status === 'canceled' && !!sub.current_period_end);
  if (!live || !sub.plan_id || !['start', 'growth', 'pro'].includes(sub.plan_id)) return false;
  if (sub.current_period_end && !(new Date(sub.current_period_end).getTime() > now.getTime())) return false;
  return true;
}

/** Paid features and the plans that include them (mirrors plan features in pricing config). */
export const featurePlans = {
  'agent:athena': ['start', 'growth', 'pro'],
  'agent:ethan': ['growth', 'pro'],
  'agent:follow-up': ['growth', 'pro'],
  pipeline: ['growth', 'pro'],
  organization: ['growth', 'pro'],
  'dashboard:operational': ['growth', 'pro'],
  'whatsapp:attendant': ['growth', 'pro'],
} as const satisfies Record<string, readonly string[]>;
export type PaidFeature = keyof typeof featurePlans;

export function canUse(sub: SubscriptionRow, feature: PaidFeature, now = new Date()) {
  if (!sub?.plan_id || !hasPaidAccess(sub, now)) return false;
  return (featurePlans[feature] as readonly string[]).includes(sub.plan_id);
}

export type AccountPlanUsage = EffectiveSubscription & {
  plan_name: string | null;
  period_start: string;
  used_interactions: number;
  interaction_limit: number | null;
  remaining_interactions: number | null;
  contact_limit: number | null;
  user_limit: number | null;
  agent_limit: number | null;
};

function nullableNumber(value: unknown) {
  return value === null || (typeof value === 'number' && Number.isFinite(value) && value >= 0);
}

/** Validates the owner-scoped usage DTO before any account number reaches the screen. */
export function parseAccountPlanUsage(value: unknown): AccountPlanUsage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Uso do plano inválido.');
  const row = value as Record<string, unknown>;
  const subscription = parseSubscription(row);
  if (typeof row['period_start'] !== 'string' || typeof row['used_interactions'] !== 'number'
    || !Number.isInteger(row['used_interactions']) || row['used_interactions'] < 0
    || !nullableNumber(row['interaction_limit']) || !nullableNumber(row['remaining_interactions'])
    || !nullableNumber(row['contact_limit']) || !nullableNumber(row['user_limit']) || !nullableNumber(row['agent_limit'])
    || (row['plan_name'] !== null && typeof row['plan_name'] !== 'string')) throw new Error('Uso do plano inválido.');
  return {
    ...subscription,
    plan_name: row['plan_name'] as string | null,
    period_start: row['period_start'],
    used_interactions: row['used_interactions'],
    interaction_limit: row['interaction_limit'] as number | null,
    remaining_interactions: row['remaining_interactions'] as number | null,
    contact_limit: row['contact_limit'] as number | null,
    user_limit: row['user_limit'] as number | null,
    agent_limit: row['agent_limit'] as number | null,
  };
}

export function interactionPercent(used: number, limit: number | null) {
  if (limit === null || limit <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((used / limit) * 100)));
}
