// Paid access is decided ONLY from backend effective subscription data, which is written exclusively by the
// server (future verified Kiwify webhook: checkout → webhook → validate → identify user → activate plan).
// Clicking a checkout button never grants access by itself.
export type EffectiveSubscription = { plan_id: string | null; status: string; current_period_end: string | null; internal_test?: boolean; company_id?: string | null };
export type SubscriptionRow = EffectiveSubscription | null | undefined;

export function parseSubscription(value: unknown): EffectiveSubscription {
  if (!value || typeof value !== 'object' || !('plan_id' in value) || !('status' in value) || !('current_period_end' in value)
    || (value.plan_id !== null && typeof value.plan_id !== 'string') || typeof value.status !== 'string'
    || (value.current_period_end !== null && typeof value.current_period_end !== 'string')) throw new Error('Assinatura inválida.');
  return { plan_id: value.plan_id, status: value.status, current_period_end: value.current_period_end, internal_test: 'internal_test' in value && value.internal_test === true, company_id: 'company_id' in value && typeof value.company_id === 'string' ? value.company_id : null };
}

export const statusLabel: Record<string, string> = {
  inactive: 'Sem assinatura', pending: 'Pagamento pendente', active: 'Ativa', past_due: 'Pagamento em atraso',
  canceled: 'Cancelada', expired: 'Expirada', refunded: 'Reembolsada',
};

/**
 * Plain-language subscription state for the signed-in page. Dates come only
 * from the backend subscription row; nothing is invented when they are absent.
 */
export function subscriptionStateMessage(sub: SubscriptionRow, now = new Date()): string {
  const end = sub?.current_period_end ? new Date(sub.current_period_end) : null;
  const endLabel = end && !Number.isNaN(end.getTime())
    ? end.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : null;
  switch (sub?.status) {
    case 'active':
      return endLabel ? `Assinatura ativa. Próxima renovação em ${endLabel}.` : 'Assinatura ativa.';
    case 'pending':
      return 'Pagamento pendente de confirmação. O plano só é liberado após a confirmação do pagamento — abrir o checkout não libera acesso.';
    case 'past_due':
      return 'Pagamento em atraso. Os recursos pagos ficam bloqueados até a regularização da cobrança.';
    case 'canceled':
      return end && end.getTime() > now.getTime() && endLabel
        ? `Assinatura cancelada, sem renovação. Seu acesso continua até ${endLabel}, fim do período já pago.`
        : 'Assinatura cancelada e período de acesso encerrado.';
    case 'refunded':
      return 'Assinatura reembolsada ou estornada. O acesso pago foi encerrado.';
    case 'expired':
      return 'Assinatura expirada. Escolha um plano para voltar a usar os recursos pagos.';
    default:
      return 'Sem assinatura ativa. Você usa os recursos gratuitos: diagnóstico e ADVEXON Score.';
  }
}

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

/** Existing agents in catalog order; mirrors agent_limit enforcement in reserve_ai_interaction. */
export const agentOrder = { athena: 1, ethan: 2, 'follow-up': 3 } as const;
export type AgentId = keyof typeof agentOrder;
/** Numeric agent allowance per plan (plan_limits.agent_limit); null = no published numeric limit. */
export const planAgentLimits: Record<string, number | null> = { start: null, growth: 3, pro: 6 };

export function canUseAgent(sub: SubscriptionRow, agentId: AgentId, now = new Date()) {
  if (!canUse(sub, `agent:${agentId}` as PaidFeature, now)) return false;
  const limit = sub?.plan_id ? planAgentLimits[sub.plan_id] : null;
  return limit === null || limit === undefined || agentOrder[agentId] <= limit;
}

/** Agents from the existing catalog included in the company's plan (0 without paid access). */
export function includedAgentCount(sub: SubscriptionRow, now = new Date()) {
  return (Object.keys(agentOrder) as AgentId[]).filter(id => canUseAgent(sub, id, now)).length;
}

export type AccountPlanUsage = EffectiveSubscription & {
  plan_name: string | null;
  period_start: string;
  used_interactions: number;
  interaction_limit: number | null;
  remaining_interactions: number | null;
  company_id: string | null;
  company_name: string | null;
  used_contacts: number | null;
  contact_limit: number | null;
  used_users: number | null;
  user_limit: number | null;
  used_agents: number | null;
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
  const optionalCount = (value: unknown) => value === undefined || value === null || (typeof value === 'number' && Number.isInteger(value) && value >= 0);
  if (typeof row['period_start'] !== 'string' || typeof row['used_interactions'] !== 'number'
    || !Number.isInteger(row['used_interactions']) || row['used_interactions'] < 0
    || !nullableNumber(row['interaction_limit']) || !nullableNumber(row['remaining_interactions'])
    || !nullableNumber(row['contact_limit']) || !nullableNumber(row['user_limit']) || !nullableNumber(row['agent_limit'])
    || !optionalCount(row['used_contacts']) || !optionalCount(row['used_users']) || !optionalCount(row['used_agents'])
    || (row['company_id'] !== undefined && row['company_id'] !== null && typeof row['company_id'] !== 'string')
    || (row['company_name'] !== undefined && row['company_name'] !== null && typeof row['company_name'] !== 'string')
    || (row['plan_name'] !== null && typeof row['plan_name'] !== 'string')) throw new Error('Uso do plano inválido.');
  return {
    ...subscription,
    plan_name: row['plan_name'] as string | null,
    period_start: row['period_start'],
    used_interactions: row['used_interactions'],
    interaction_limit: row['interaction_limit'] as number | null,
    remaining_interactions: row['remaining_interactions'] as number | null,
    company_id: (row['company_id'] as string | null | undefined) ?? null,
    company_name: (row['company_name'] as string | null | undefined) ?? null,
    used_contacts: (row['used_contacts'] as number | null | undefined) ?? null,
    contact_limit: row['contact_limit'] as number | null,
    used_users: (row['used_users'] as number | null | undefined) ?? null,
    user_limit: row['user_limit'] as number | null,
    used_agents: (row['used_agents'] as number | null | undefined) ?? null,
    agent_limit: row['agent_limit'] as number | null,
  };
}

export function interactionPercent(used: number, limit: number | null) {
  if (limit === null || limit <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((used / limit) * 100)));
}

/** True when company usage reached a published numeric limit (null limit never blocks). */
export function isAtLimit(used: number | null, limit: number | null) {
  return used !== null && limit !== null && used >= limit;
}
