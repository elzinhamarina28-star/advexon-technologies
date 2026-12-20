CREATE TABLE public.plan_limits (
  id text PRIMARY KEY,
  name text NOT NULL,
  monthly_ai_interactions integer NOT NULL,
  contact_limit integer,
  user_limit integer NOT NULL,
  agent_limit integer,
  display_order integer NOT NULL UNIQUE,
  CONSTRAINT plan_limits_id_check CHECK (id IN ('start', 'growth', 'pro')),
  CONSTRAINT plan_limits_ai_positive CHECK (monthly_ai_interactions > 0),
  CONSTRAINT plan_limits_contacts_valid CHECK (contact_limit IS NULL OR contact_limit >= 0),
  CONSTRAINT plan_limits_users_positive CHECK (user_limit > 0),
  CONSTRAINT plan_limits_agents_valid CHECK (agent_limit IS NULL OR agent_limit > 0)
);

GRANT SELECT ON public.plan_limits TO authenticated;
GRANT ALL ON public.plan_limits TO service_role;
ALTER TABLE public.plan_limits ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Authenticated users read plan limits" ON public.plan_limits
  FOR SELECT TO authenticated USING (true);

INSERT INTO public.plan_limits
  (id, name, monthly_ai_interactions, contact_limit, user_limit, agent_limit, display_order)
VALUES
  ('start', 'START', 100, NULL, 1, NULL, 1),
  ('growth', 'GROWTH', 1000, 500, 3, 3, 2),
  ('pro', 'PRO', 5000, 2000, 10, 6, 3);

COMMENT ON COLUMN public.plan_limits.contact_limit IS 'NULL means that no contact allowance is published for this plan.';
COMMENT ON COLUMN public.plan_limits.agent_limit IS 'NULL means that no numeric agent allowance is published for this plan.';

ALTER TABLE public.subscriptions ALTER COLUMN plan_id SET DEFAULT 'start';
UPDATE public.subscriptions SET plan_id = 'start' WHERE plan_id IS NULL;
ALTER TABLE public.subscriptions ALTER COLUMN plan_id SET NOT NULL;
ALTER TABLE public.subscriptions
  ADD CONSTRAINT subscriptions_plan_limit_fkey FOREIGN KEY (plan_id) REFERENCES public.plan_limits(id) NOT VALID;
ALTER TABLE public.subscriptions VALIDATE CONSTRAINT subscriptions_plan_limit_fkey;

CREATE OR REPLACE FUNCTION public.reserve_ai_interaction(request_key uuid, content_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  uid uuid := auth.uid();
  sub jsonb;
  cap integer;
  previous public.ai_requests%ROWTYPE;
  used integer;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE='42501'; END IF;
  IF content_hash IS NULL OR length(content_hash) <> 64 THEN RAISE EXCEPTION 'Invalid request'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('ai:' || uid::text, 0));
  sub := public.get_effective_subscription();

  IF NOT (
    COALESCE(sub->>'plan_id' IN ('start','growth','pro'), false)
    AND COALESCE(
      (sub->>'internal_test' = 'true' AND sub->>'status' = 'active')
      OR (sub->>'status' = 'active' AND sub->>'current_period_end' IS NOT NULL
          AND (sub->>'current_period_end')::timestamptz > now())
      OR (sub->>'status' = 'canceled' AND sub->>'current_period_end' IS NOT NULL
          AND (sub->>'current_period_end')::timestamptz > now()),
      false
    )
  ) THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'access');
  END IF;

  UPDATE public.ai_requests
    SET status = 'expired'
    WHERE user_id = uid AND status = 'pending' AND created_at < now() - interval '2 minutes';

  SELECT * INTO previous FROM public.ai_requests WHERE user_id = uid AND request_id = request_key;
  IF FOUND THEN
    IF previous.fingerprint <> content_hash THEN RETURN jsonb_build_object('allowed', false, 'reason', 'conflict'); END IF;
    IF previous.status NOT IN ('expired', 'failed') THEN
      RETURN jsonb_build_object('allowed', false, 'reason', previous.status, 'reply', previous.reply);
    END IF;
  END IF;

  SELECT COALESCE((
    SELECT monthly_ai_interactions FROM public.plan_limits WHERE id = sub->>'plan_id'
  ), 0) INTO cap;
  SELECT count(*) INTO used FROM public.ai_requests
    WHERE user_id = uid AND period_start = date_trunc('month', now() AT TIME ZONE 'UTC')::date
      AND status IN ('pending', 'completed');
  IF used >= cap THEN RETURN jsonb_build_object('allowed', false, 'reason', 'limit'); END IF;

  IF previous.request_id IS NOT NULL THEN
    UPDATE public.ai_requests SET status = 'pending', reply = NULL, created_at = now(),
      period_start = date_trunc('month', now() AT TIME ZONE 'UTC')::date
      WHERE user_id = uid AND request_id = request_key;
  ELSE
    INSERT INTO public.ai_requests(user_id, request_id, fingerprint) VALUES (uid, request_key, content_hash);
  END IF;
  RETURN jsonb_build_object('allowed', true);
END $function$;

CREATE OR REPLACE FUNCTION public.enforce_opportunity_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  cap integer;
  selected_plan text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('contacts:' || NEW.user_id::text, 0));
  SELECT plan_id INTO selected_plan FROM public.internal_test_accounts
    WHERE user_id = NEW.user_id AND enabled;
  IF NOT FOUND THEN
    SELECT plan_id INTO selected_plan FROM public.subscriptions
      WHERE user_id = NEW.user_id AND status IN ('active','canceled')
        AND current_period_end IS NOT NULL AND current_period_end > now();
  END IF;
  SELECT COALESCE((
    SELECT contact_limit FROM public.plan_limits WHERE id = selected_plan
  ), 0) INTO cap;
  IF (SELECT count(*) FROM public.opportunities WHERE user_id = NEW.user_id) >= cap THEN
    RAISE EXCEPTION 'Limite de contatos do plano atingido.' USING ERRCODE='P0001';
  END IF;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION public.get_account_plan_usage()
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  uid uuid := auth.uid();
  sub jsonb;
  catalog public.plan_limits%ROWTYPE;
  period date := date_trunc('month', now() AT TIME ZONE 'UTC')::date;
  used integer;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE='42501'; END IF;
  sub := public.get_effective_subscription();
  SELECT * INTO catalog FROM public.plan_limits WHERE id = sub->>'plan_id';
  SELECT count(*) INTO used FROM public.ai_requests
    WHERE user_id = uid AND period_start = period
      AND (status = 'completed' OR (status = 'pending' AND created_at >= now() - interval '2 minutes'));

  RETURN jsonb_build_object(
    'plan_id', sub->>'plan_id',
    'plan_name', catalog.name,
    'status', sub->>'status',
    'current_period_end', sub->>'current_period_end',
    'internal_test', COALESCE((sub->>'internal_test')::boolean, false),
    'period_start', period,
    'used_interactions', used,
    'interaction_limit', catalog.monthly_ai_interactions,
    'remaining_interactions', GREATEST(catalog.monthly_ai_interactions - used, 0),
    'contact_limit', catalog.contact_limit,
    'user_limit', catalog.user_limit,
    'agent_limit', catalog.agent_limit
  );
END $function$;

REVOKE ALL ON FUNCTION public.get_account_plan_usage() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_account_plan_usage() TO authenticated, service_role;