-- Rollback-only regression for company quotas (migration 0010). Run manually
-- with a privileged SQL session against the project database. Synthetic UUIDs
-- only; no auth accounts, billing or model calls. Always ROLLBACK.
BEGIN;
INSERT INTO public.companies(id, name, created_by) VALUES
  ('00000000-0000-4000-8000-0000000000c1', 'Empresa Cota Teste', '00000000-0000-4000-8000-0000000000a1'),
  ('00000000-0000-4000-8000-0000000000c2', 'Empresa Membro Teste', '00000000-0000-4000-8000-0000000000a2'),
  ('00000000-0000-4000-8000-0000000000c3', 'Empresa Start Teste', '00000000-0000-4000-8000-0000000000a4'),
  ('00000000-0000-4000-8000-0000000000c4', 'Empresa Sem Assinatura', '00000000-0000-4000-8000-0000000000a5'),
  ('00000000-0000-4000-8000-0000000000c5', 'Empresa Outra Teste', '00000000-0000-4000-8000-0000000000a3');
INSERT INTO public.company_members(company_id, user_id, role) VALUES
  ('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000a1', 'owner'),
  ('00000000-0000-4000-8000-0000000000c2', '00000000-0000-4000-8000-0000000000a2', 'owner'),
  ('00000000-0000-4000-8000-0000000000c3', '00000000-0000-4000-8000-0000000000a4', 'owner'),
  ('00000000-0000-4000-8000-0000000000c4', '00000000-0000-4000-8000-0000000000a5', 'owner'),
  ('00000000-0000-4000-8000-0000000000c5', '00000000-0000-4000-8000-0000000000a3', 'owner');
INSERT INTO public.subscriptions(user_id, company_id, plan_id, status, current_period_end) VALUES
  ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000c1', 'growth', 'active', now() + interval '30 days'),
  ('00000000-0000-4000-8000-0000000000a2', '00000000-0000-4000-8000-0000000000c2', 'start', 'inactive', NULL),
  ('00000000-0000-4000-8000-0000000000a4', '00000000-0000-4000-8000-0000000000c3', 'start', 'active', now() + interval '30 days'),
  ('00000000-0000-4000-8000-0000000000a5', '00000000-0000-4000-8000-0000000000c4', 'start', 'inactive', NULL),
  ('00000000-0000-4000-8000-0000000000a3', '00000000-0000-4000-8000-0000000000c5', 'start', 'inactive', NULL);

DO $$
DECLARE r jsonb; u jsonb; key uuid := gen_random_uuid();
BEGIN
  -- Member limit: GROWTH allows 3 users in the company, the 4th is blocked.
  INSERT INTO public.company_members(company_id, user_id, role) VALUES
    ('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000a2', 'agent'),
    ('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000a6', 'agent');
  BEGIN
    INSERT INTO public.company_members(company_id, user_id, role)
      VALUES ('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000a7', 'agent');
    RAISE EXCEPTION 'member limit not enforced';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'Limite de usuários do plano atingido.' THEN RAISE; END IF;
  END;
  -- START allows only the owner.
  BEGIN
    INSERT INTO public.company_members(company_id, user_id, role)
      VALUES ('00000000-0000-4000-8000-0000000000c3', '00000000-0000-4000-8000-0000000000a6', 'agent');
    RAISE EXCEPTION 'start member limit not enforced';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'Limite de usuários do plano atingido.' THEN RAISE; END IF;
  END;

  -- Member with an inactive personal subscription uses the company plan/quota.
  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000a2', true);
  r := public.get_effective_subscription();
  IF r->>'plan_id' <> 'growth' OR r->>'company_id' <> '00000000-0000-4000-8000-0000000000c1'
    THEN RAISE EXCEPTION 'member effective subscription is not the company plan: %', r; END IF;
  IF NOT public.has_operational_access() THEN RAISE EXCEPTION 'member operational access denied'; END IF;
  r := public.reserve_ai_interaction(key, repeat('a', 64), 'ethan');
  IF r->>'allowed' <> 'true' THEN RAISE EXCEPTION 'member reservation failed: %', r; END IF;
  r := public.reserve_ai_interaction(key, repeat('a', 64), 'ethan');
  IF r->>'reason' <> 'pending' THEN RAISE EXCEPTION 'idempotent replay failed: %', r; END IF;
  UPDATE public.ai_requests SET created_at = now() - interval '3 minutes'
    WHERE user_id = '00000000-0000-4000-8000-0000000000a2' AND request_id = key;
  r := public.reserve_ai_interaction(key, repeat('a', 64), 'ethan');
  IF r->>'allowed' <> 'true' THEN RAISE EXCEPTION 'stale reservation did not expire: %', r; END IF;

  -- Owner consumes the same company quota.
  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000a1', true);
  r := public.reserve_ai_interaction(gen_random_uuid(), repeat('a', 64), 'athena');
  IF r->>'allowed' <> 'true' THEN RAISE EXCEPTION 'owner reservation failed: %', r; END IF;
  u := public.get_account_plan_usage();
  IF (u->>'used_interactions')::int <> 2 OR (u->>'used_users')::int <> 3
     OR (u->>'used_agents')::int <> 3 OR (u->>'contact_limit')::int <> 500
    THEN RAISE EXCEPTION 'shared company usage mismatch: %', u; END IF;

  -- Contact limit is shared by the company (catalog shrunk inside this txn).
  UPDATE public.plan_limits SET contact_limit = 1 WHERE id = 'growth';
  INSERT INTO public.opportunities(user_id, company_id, name)
    VALUES ('00000000-0000-4000-8000-0000000000a2', '00000000-0000-4000-8000-0000000000c1', 'contato membro');
  BEGIN
    INSERT INTO public.opportunities(user_id, company_id, name)
      VALUES ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000c1', 'contato dono');
    RAISE EXCEPTION 'company contact limit not enforced';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'Limite de contatos do plano atingido.' THEN RAISE; END IF;
  END;
  UPDATE public.plan_limits SET contact_limit = 500 WHERE id = 'growth';

  -- Agent limit is numeric when published (catalog shrunk inside this txn).
  UPDATE public.plan_limits SET agent_limit = 2 WHERE id = 'growth';
  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000a2', true);
  r := public.reserve_ai_interaction(gen_random_uuid(), repeat('a', 64), 'follow-up');
  IF r->>'reason' <> 'agent' THEN RAISE EXCEPTION 'agent limit not enforced: %', r; END IF;
  UPDATE public.plan_limits SET agent_limit = 3 WHERE id = 'growth';

  -- Outsider: no paid access, no shared quota.
  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000a3', true);
  IF public.has_operational_access() THEN RAISE EXCEPTION 'outsider received operational access'; END IF;
  r := public.reserve_ai_interaction(gen_random_uuid(), repeat('a', 64), 'athena');
  IF r->>'reason' <> 'access' THEN RAISE EXCEPTION 'outsider reservation not denied: %', r; END IF;
  u := public.get_account_plan_usage();
  IF (u->>'used_interactions')::int <> 0 OR (u->>'used_users')::int <> 1
    THEN RAISE EXCEPTION 'outsider usage leaked company quota: %', u; END IF;
  BEGIN
    INSERT INTO public.opportunities(user_id, company_id, name)
      VALUES ('00000000-0000-4000-8000-0000000000a3', '00000000-0000-4000-8000-0000000000c1', 'invasao');
    RAISE EXCEPTION 'outsider inserted into another company';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  -- START: ATHENA allowed, ETHAN denied by agent matrix, NULL contact limit
  -- does not block an active plan.
  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000a4', true);
  r := public.reserve_ai_interaction(gen_random_uuid(), repeat('a', 64), 'athena');
  IF r->>'allowed' <> 'true' THEN RAISE EXCEPTION 'start athena failed: %', r; END IF;
  r := public.reserve_ai_interaction(gen_random_uuid(), repeat('a', 64), 'ethan');
  IF r->>'reason' <> 'agent' THEN RAISE EXCEPTION 'start ethan not denied: %', r; END IF;
  INSERT INTO public.opportunities(user_id, company_id, name)
    SELECT '00000000-0000-4000-8000-0000000000a4', '00000000-0000-4000-8000-0000000000c3', 'start ' || g
    FROM generate_series(1, 3) g;

  -- No subscription: contacts blocked.
  BEGIN
    INSERT INTO public.opportunities(user_id, company_id, name)
      VALUES ('00000000-0000-4000-8000-0000000000a5', '00000000-0000-4000-8000-0000000000c4', 'sem plano');
    RAISE EXCEPTION 'no-subscription contact not blocked';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'Limite de contatos do plano atingido.' THEN RAISE; END IF;
  END;
END $$;
ROLLBACK;
