import { describe, expect, it } from 'vitest';
import {
  agentOrder, canUseAgent, includedAgentCount, isAtLimit, parseAccountPlanUsage,
  parseSubscription, planAgentLimits,
} from '@/features/client-app/entitlements';
import { agents } from '@/features/agents/definitions';
import { plans } from '@/features/pricing/config';

const now = new Date('2026-12-20T00:00:00Z');
const end = '2027-01-20T00:00:00Z';
const sub = (plan_id: string, status = 'active', current_period_end: string | null = end) =>
  ({ plan_id, status, current_period_end });

describe('agent enforcement by company plan (featurePlans + agent_limit)', () => {
  it('START includes only ATHENA; its agent_limit is null (no numeric block beyond the matrix)', () => {
    expect(canUseAgent(sub('start'), 'athena', now)).toBe(true);
    expect(canUseAgent(sub('start'), 'ethan', now)).toBe(false);
    expect(canUseAgent(sub('start'), 'follow-up', now)).toBe(false);
    expect(includedAgentCount(sub('start'), now)).toBe(1);
  });
  it('GROWTH (limit 3) and PRO (limit 6) include the three existing agents', () => {
    for (const plan of ['growth', 'pro']) {
      expect(canUseAgent(sub(plan), 'athena', now)).toBe(true);
      expect(canUseAgent(sub(plan), 'ethan', now)).toBe(true);
      expect(canUseAgent(sub(plan), 'follow-up', now)).toBe(true);
      expect(includedAgentCount(sub(plan), now)).toBe(3);
    }
  });
  it('no subscription / expired period includes no agent', () => {
    expect(canUseAgent(sub('start', 'inactive', null), 'athena', now)).toBe(false);
    expect(canUseAgent(sub('growth', 'canceled', '2026-12-01T00:00:00Z'), 'ethan', now)).toBe(false);
    expect(canUseAgent(null, 'athena', now)).toBe(false);
    expect(includedAgentCount(sub('pro', 'inactive', null), now)).toBe(0);
  });
  it('canceled within the paid period keeps agents', () => {
    expect(canUseAgent(sub('growth', 'canceled'), 'follow-up', now)).toBe(true);
  });
  it('mirrors the published catalog: pricing limits and agent order', () => {
    for (const plan of plans) expect(planAgentLimits[plan.id]).toBe(plan.limits.agents);
    for (const agent of agents) expect(agentOrder[agent.id as keyof typeof agentOrder]).toBe(agent.order);
  });
});

describe('company quota DTO and limit warnings', () => {
  const usage = {
    plan_id: 'growth', plan_name: 'GROWTH', status: 'active', current_period_end: end,
    internal_test: false, company_id: 'company-1', company_name: 'Empresa Exemplo',
    period_start: '2026-12-01', used_interactions: 900, interaction_limit: 1000,
    remaining_interactions: 100, used_contacts: 500, contact_limit: 500,
    used_users: 3, user_limit: 3, used_agents: 3, agent_limit: 3,
  };
  it('parses company usage for interactions, contacts, users and agents', () => {
    expect(parseAccountPlanUsage(usage)).toMatchObject({
      company_name: 'Empresa Exemplo', used_contacts: 500, used_users: 3, used_agents: 3,
    });
  });
  it('tolerates the pre-company DTO (missing counters render as unknown, not zero)', () => {
    const legacy = { ...usage } as Record<string, unknown>;
    for (const key of ['company_id', 'company_name', 'used_contacts', 'used_users', 'used_agents']) delete legacy[key];
    const parsed = parseAccountPlanUsage(legacy);
    expect(parsed.used_contacts).toBeNull();
    expect(parsed.company_name).toBeNull();
  });
  it('rejects malformed company counters', () => {
    expect(() => parseAccountPlanUsage({ ...usage, used_users: -1 })).toThrow();
    expect(() => parseAccountPlanUsage({ ...usage, used_agents: 1.5 })).toThrow();
  });
  it('null limit (START contacts/agents) is never "at limit"', () => {
    expect(isAtLimit(10_000, null)).toBe(false);
    expect(isAtLimit(null, 500)).toBe(false);
    expect(isAtLimit(500, 500)).toBe(true);
    expect(isAtLimit(499, 500)).toBe(false);
  });
  it('effective subscription carries the company id', () => {
    expect(parseSubscription({ plan_id: 'growth', status: 'active', current_period_end: end, company_id: 'c1' }).company_id).toBe('c1');
    expect(parseSubscription({ plan_id: 'start', status: 'inactive', current_period_end: null }).company_id).toBeNull();
  });
});
