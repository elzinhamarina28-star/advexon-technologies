import { describe, expect, it } from 'vitest';
import { hasPaidAccess, subscriptionStateMessage } from '@/features/client-app/entitlements';

const now = new Date('2026-10-08T00:00:00Z');
describe('paid access comes only from an active backend subscription', () => {
  it('denies when there is no subscription row', () => expect(hasPaidAccess(null, now)).toBe(false));
  it('denies inactive/pending status even with a plan', () => expect(hasPaidAccess({ plan_id: 'growth', status: 'pending', current_period_end: null }, now)).toBe(false));
  it('denies an expired period', () => expect(hasPaidAccess({ plan_id: 'pro', status: 'active', current_period_end: '2026-10-01T00:00:00Z' }, now)).toBe(false));
  it('grants active plan within period', () => expect(hasPaidAccess({ plan_id: 'start', status: 'active', current_period_end: '2026-11-01T00:00:00Z' }, now)).toBe(true));
});
import { canUse, featurePlans } from '@/features/client-app/entitlements';
describe('ETHAN and FOLLOW-UP require active GROWTH or PRO', () => {
  const end = '2026-11-01T00:00:00Z';
  it('denies START', () => expect(canUse({ plan_id: 'start', status: 'active', current_period_end: end }, 'agent:ethan', now)).toBe(false));
  it('grants GROWTH', () => expect(canUse({ plan_id: 'growth', status: 'active', current_period_end: end }, 'agent:follow-up', now)).toBe(true));
  it('denies PRO when pending', () => expect(canUse({ plan_id: 'pro', status: 'pending', current_period_end: end }, 'agent:ethan', now)).toBe(false));
});
describe('implemented plan matrix and fail-closed access', () => {
  it.each((Object.keys(featurePlans) as (keyof typeof featurePlans)[]).filter(f => f !== 'agent:athena'))('requires GROWTH or PRO for %s', feature => {
    expect(canUse({ plan_id: 'start', status: 'active', current_period_end: null }, feature, now)).toBe(false);
    expect(canUse({ plan_id: 'growth', status: 'active', current_period_end: null }, feature, now)).toBe(true);
    expect(canUse({ plan_id: 'pro', status: 'active', current_period_end: null }, feature, now)).toBe(true);
  });
  it('does not let an internal marker alone grant paid access', () => {
    expect(canUse({ plan_id: 'pro', status: 'inactive', current_period_end: null, internal_test: true }, 'agent:athena', now)).toBe(false);
  });
  it('denies invalid or exactly expired periods', () => {
    expect(hasPaidAccess({ plan_id: 'growth', status: 'active', current_period_end: 'invalid' }, now)).toBe(false);
    expect(hasPaidAccess({ plan_id: 'growth', status: 'active', current_period_end: now.toISOString() }, now)).toBe(false);
  });
  it('denies unknown plans', () => expect(hasPaidAccess({ plan_id: 'other', status: 'active', current_period_end: null }, now)).toBe(false));
});

describe('owner launch decisions', () => {
  const now = new Date('2026-10-19T00:00:00Z');
  it('START includes basic AI (ATHENA)', () => expect(canUse({ plan_id: 'start', status: 'active', current_period_end: '2026-11-01T00:00:00Z' }, 'agent:athena', now)).toBe(true));
  it('canceled keeps access until paid period end', () => expect(hasPaidAccess({ plan_id: 'growth', status: 'canceled', current_period_end: '2026-11-01T00:00:00Z' }, now)).toBe(true));
  it('canceled loses access after period end', () => expect(hasPaidAccess({ plan_id: 'growth', status: 'canceled', current_period_end: '2026-10-01T00:00:00Z' }, now)).toBe(false));
  it('canceled without period end has no access', () => expect(hasPaidAccess({ plan_id: 'growth', status: 'canceled', current_period_end: null }, now)).toBe(false));
  it('refunded has no access', () => expect(hasPaidAccess({ plan_id: 'pro', status: 'refunded', current_period_end: '2026-11-01T00:00:00Z' }, now)).toBe(false));
});

import { interactionPercent, parseAccountPlanUsage } from '@/features/client-app/entitlements';
describe('account plan usage shown on the subscription page', () => {
  const usage = {
    plan_id: 'growth', plan_name: 'GROWTH', status: 'active', current_period_end: '2027-01-01T00:00:00Z',
    internal_test: false, period_start: '2026-12-01', used_interactions: 250, interaction_limit: 1000,
    remaining_interactions: 750, contact_limit: 500, user_limit: 3, agent_limit: 3,
  };
  it('accepts the owner-scoped usage DTO from the database', () => {
    expect(parseAccountPlanUsage(usage)).toMatchObject({ used_interactions: 250, interaction_limit: 1000, remaining_interactions: 750 });
  });
  it('accepts unpublished limits as null (START contacts/agents)', () => {
    const start = { ...usage, plan_id: 'start', plan_name: 'START', interaction_limit: 100, contact_limit: null, agent_limit: null };
    expect(parseAccountPlanUsage(start).contact_limit).toBeNull();
  });
  it('rejects malformed counters instead of rendering them', () => {
    expect(() => parseAccountPlanUsage({ ...usage, used_interactions: -1 })).toThrow();
    expect(() => parseAccountPlanUsage({ ...usage, used_interactions: 1.5 })).toThrow();
    expect(() => parseAccountPlanUsage(null)).toThrow();
  });
  it('clamps the usage bar percentage', () => {
    expect(interactionPercent(250, 1000)).toBe(25);
    expect(interactionPercent(1500, 1000)).toBe(100);
    expect(interactionPercent(10, null)).toBe(0);
  });
});

describe('subscriptionStateMessage', () => {
  const now = new Date('2026-12-20T12:00:00Z');
  it('descreve cada estado sem inventar datas', () => {
    expect(subscriptionStateMessage(null, now)).toContain('Sem assinatura ativa');
    expect(subscriptionStateMessage({ plan_id: 'start', status: 'pending', current_period_end: null }, now)).toContain('Pagamento pendente');
    expect(subscriptionStateMessage({ plan_id: 'growth', status: 'active', current_period_end: '2027-01-15T12:00:00Z' }, now)).toContain('15/01/2027');
    expect(subscriptionStateMessage({ plan_id: 'growth', status: 'past_due', current_period_end: '2026-12-15T12:00:00Z' }, now)).toContain('em atraso');
    expect(subscriptionStateMessage({ plan_id: 'pro', status: 'canceled', current_period_end: '2027-01-15T12:00:00Z' }, now)).toContain('continua até 15/01/2027');
    expect(subscriptionStateMessage({ plan_id: 'pro', status: 'canceled', current_period_end: '2026-12-01T12:00:00Z' }, now)).toContain('encerrado');
    expect(subscriptionStateMessage({ plan_id: 'pro', status: 'refunded', current_period_end: '2027-01-15T12:00:00Z' }, now)).toContain('reembolsada');
  });
});
