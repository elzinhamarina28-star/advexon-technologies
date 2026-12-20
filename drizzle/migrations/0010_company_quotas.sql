-- Bloco 1: cotas por empresa.
-- A assinatura passa a pertencer à empresa (subscriptions.company_id) e todas
-- as cotas (interações IA, contatos/oportunidades, usuários/membros e agentes)
-- são contadas e bloqueadas por empresa, não por usuário. Dois membros da
-- mesma empresa consomem a mesma cota; usuário de outra empresa não lê nem
-- consome cota alheia (RLS por company_id + RPCs SECURITY DEFINER).
-- Limites NULL em plan_limits (contatos/agentes do START) significam "sem
-- limite numérico publicado": plano ativo com limite NULL nunca é tratado
-- como zero. Sem assinatura ativa continua sem acesso pago.

ALTER TABLE public.subscriptions ADD COLUMN IF NOT EXISTS company_id uuid;
ALTER TABLE public.ai_requests ADD COLUMN IF NOT EXISTS company_id uuid;
ALTER TABLE public.ai_requests ADD COLUMN IF NOT EXISTS agent_id text;
ALTER TABLE public.ai_requests
  ADD CONSTRAINT ai_requests_agent_id_check
  CHECK (agent_id IS NULL OR agent_id IN ('athena', 'ethan', 'follow-up')) NOT VALID;
ALTER TABLE public.ai_requests VALIDATE CONSTRAINT ai_requests_agent_id_check;

COMMENT ON COLUMN public.subscriptions.company_id IS 'Empresa dona da assinatura e das cotas do plano.';
COMMENT ON COLUMN public.ai_requests.company_id IS 'Empresa que consumiu a interação (cota compartilhada entre membros).';
COMMENT ON COLUMN public.ai_requests.agent_id IS 'Agente existente que consumiu a interação (athena/ethan/follow-up); NULL para atendente genérico.';

-- Acesso pago vigente: ativa (período nulo ou futuro) ou cancelada até o fim
-- do período já pago. Mesma regra de hasPaidAccess no cliente.
CREATE OR REPLACE FUNCTION public.subscription_is_live(_status text, _period_end timestamptz)
RETURNS boolean LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT COALESCE(
    (_status = 'active' AND (_period_end IS NULL OR _period_end > now()))
    OR (_status = 'canceled' AND _period_end IS NOT NULL AND _period_end > now()),
    false);
$$;
REVOKE ALL ON FUNCTION public.subscription_is_live(text, timestamptz) FROM PUBLIC, anon, authenticated;

-- Plano vigente de uma empresa: teste interno do dono governa a empresa;
-- senão a assinatura da empresa, preferindo a linha do dono.
CREATE OR REPLACE FUNCTION public.company_plan_state(_company uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  owner_id uuid;
  test_plan text;
  sub public.subscriptions%ROWTYPE;
BEGIN
  SELECT user_id INTO owner_id FROM public.company_members
    WHERE company_id = _company AND role = 'owner' ORDER BY created_at, user_id LIMIT 1;
  IF owner_id IS NOT NULL THEN
    SELECT plan_id INTO test_plan FROM public.internal_test_accounts
      WHERE user_id = owner_id AND enabled;
    IF FOUND THEN
      RETURN jsonb_build_object('plan_id', test_plan, 'status', 'active',
        'current_period_end', NULL, 'internal_test', true, 'owner_user_id', owner_id);
    END IF;
  END IF;
  SELECT * INTO sub FROM public.subscriptions
    WHERE company_id = _company
    ORDER BY (user_id = owner_id) DESC,
             public.subscription_is_live(status, current_period_end) DESC,
             updated_at DESC
    LIMIT 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('plan_id', NULL, 'status', 'inactive',
      'current_period_end', NULL, 'internal_test', false, 'owner_user_id', owner_id);
  END IF;
  RETURN jsonb_build_object('plan_id', sub.plan_id, 'status', sub.status,
    'current_period_end', sub.current_period_end, 'internal_test', false,
    'owner_user_id', owner_id, 'subscription_user_id', sub.user_id);
END $$;
REVOKE ALL ON FUNCTION public.company_plan_state(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.plan_state_is_live(_state jsonb)
RETURNS boolean LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT COALESCE(_state->>'plan_id' IN ('start', 'growth', 'pro'), false)
     AND public.subscription_is_live(_state->>'status', (_state->>'current_period_end')::timestamptz);
$$;
REVOKE ALL ON FUNCTION public.plan_state_is_live(jsonb) FROM PUBLIC, anon, authenticated;

-- Empresa ativa do usuário (sem criar nada): a empresa com plano pago vigente
-- vence, depois a empresa da qual ele é dono, depois a associação mais antiga.
-- Assim, quem é convidado para uma empresa pagante opera nela e compartilha a
-- cota, enquanto conta solo continua na própria empresa.
CREATE OR REPLACE FUNCTION public.resolve_company_for(_user uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT cm.company_id
  FROM public.company_members cm
  WHERE cm.user_id = _user
  ORDER BY
    (cm.role = 'owner' AND EXISTS (
      SELECT 1 FROM public.internal_test_accounts t WHERE t.user_id = _user AND t.enabled)) DESC,
    public.plan_state_is_live(public.company_plan_state(cm.company_id)) DESC,
    (cm.role = 'owner') DESC,
    cm.created_at, cm.company_id
  LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.resolve_company_for(uuid) FROM PUBLIC, anon, authenticated;

-- Cria a empresa do usuário na primeira utilização; membros nunca entram
-- sozinhos em outra empresa.
CREATE OR REPLACE FUNCTION public.ensure_company_for(_user uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE cid uuid; cname text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('company:' || _user::text, 0));
  cid := public.resolve_company_for(_user);
  IF cid IS NOT NULL THEN RETURN cid; END IF;
  SELECT NULLIF(trim(company_name), '') INTO cname FROM public.profiles WHERE id = _user;
  INSERT INTO public.companies(name, created_by) VALUES (COALESCE(cname, 'Minha empresa'), _user) RETURNING id INTO cid;
  INSERT INTO public.company_members(company_id, user_id, role) VALUES (cid, _user, 'owner');
  RETURN cid;
END $$;
REVOKE ALL ON FUNCTION public.ensure_company_for(uuid) FROM PUBLIC, anon, authenticated;

-- Empresa própria (da qual o usuário é dono): destino da compra/assinatura
-- pessoal, para o pagamento nunca cair na empresa de outra pessoa.
CREATE OR REPLACE FUNCTION public.own_company_for(_user uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE cid uuid; cname text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('company:' || _user::text, 0));
  SELECT company_id INTO cid FROM public.company_members
    WHERE user_id = _user AND role = 'owner' ORDER BY created_at, company_id LIMIT 1;
  IF cid IS NOT NULL THEN RETURN cid; END IF;
  SELECT NULLIF(trim(company_name), '') INTO cname FROM public.profiles WHERE id = _user;
  INSERT INTO public.companies(name, created_by) VALUES (COALESCE(cname, 'Minha empresa'), _user) RETURNING id INTO cid;
  INSERT INTO public.company_members(company_id, user_id, role) VALUES (cid, _user, 'owner');
  RETURN cid;
END $$;
REVOKE ALL ON FUNCTION public.own_company_for(uuid) FROM PUBLIC, anon, authenticated;

-- Assinatura efetiva do usuário = assinatura da empresa ativa dele.
-- Teste interno próprio continua prevalecendo só para a própria conta; o
-- teste interno do dono libera a empresa sem expor o painel de teste ao membro.
CREATE OR REPLACE FUNCTION public.effective_subscription_for(_user uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  test_plan text;
  cid uuid;
  state jsonb;
  own public.subscriptions%ROWTYPE;
BEGIN
  SELECT plan_id INTO test_plan FROM public.internal_test_accounts
    WHERE user_id = _user AND enabled;
  IF FOUND THEN
    RETURN jsonb_build_object('plan_id', test_plan, 'status', 'active',
      'current_period_end', NULL, 'internal_test', true,
      'company_id', public.resolve_company_for(_user));
  END IF;
  cid := public.resolve_company_for(_user);
  IF cid IS NOT NULL THEN
    state := public.company_plan_state(cid);
    RETURN jsonb_build_object(
      'plan_id', state->>'plan_id',
      'status', state->>'status',
      'current_period_end', state->'current_period_end',
      'internal_test', false,
      'company_internal_test', COALESCE((state->>'internal_test')::boolean, false),
      'company_id', cid);
  END IF;
  SELECT * INTO own FROM public.subscriptions WHERE user_id = _user;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('plan_id', NULL, 'status', 'inactive',
      'current_period_end', NULL, 'internal_test', false, 'company_id', NULL);
  END IF;
  RETURN jsonb_build_object('plan_id', own.plan_id, 'status', own.status,
    'current_period_end', own.current_period_end, 'internal_test', false,
    'company_id', own.company_id);
END $$;
REVOKE ALL ON FUNCTION public.effective_subscription_for(uuid) FROM PUBLIC, anon, authenticated;

-- Backfill seguro: assinatura pessoal vai para a empresa própria do comprador;
-- uso e registros existentes vão para a empresa ativa de quem os criou.
UPDATE public.subscriptions SET company_id = public.own_company_for(user_id) WHERE company_id IS NULL;
UPDATE public.ai_requests SET company_id = public.ensure_company_for(user_id) WHERE company_id IS NULL;
UPDATE public.opportunities SET company_id = public.ensure_company_for(user_id) WHERE company_id IS NULL;
UPDATE public.tasks SET company_id = public.ensure_company_for(user_id) WHERE company_id IS NULL;

ALTER TABLE public.subscriptions
  ADD CONSTRAINT subscriptions_company_id_fkey
  FOREIGN KEY (company_id) REFERENCES public.companies(id) NOT VALID;
ALTER TABLE public.subscriptions VALIDATE CONSTRAINT subscriptions_company_id_fkey;
ALTER TABLE public.ai_requests
  ADD CONSTRAINT ai_requests_company_id_fkey
  FOREIGN KEY (company_id) REFERENCES public.companies(id) NOT VALID;
ALTER TABLE public.ai_requests VALIDATE CONSTRAINT ai_requests_company_id_fkey;

ALTER TABLE public.subscriptions ALTER COLUMN company_id SET NOT NULL;
ALTER TABLE public.ai_requests ALTER COLUMN company_id SET NOT NULL;
ALTER TABLE public.opportunities ALTER COLUMN company_id SET NOT NULL;
ALTER TABLE public.tasks ALTER COLUMN company_id SET NOT NULL;

CREATE INDEX IF NOT EXISTS subscriptions_company_id_idx ON public.subscriptions (company_id);
CREATE INDEX IF NOT EXISTS ai_requests_company_period_idx
  ON public.ai_requests (company_id, period_start, status);
CREATE INDEX IF NOT EXISTS opportunities_company_id_idx ON public.opportunities (company_id);
CREATE INDEX IF NOT EXISTS tasks_company_id_idx ON public.tasks (company_id);

-- Leitura por empresa: membro lê a assinatura e os registros da própria
-- empresa; outra empresa continua invisível. Criador continua sendo quem
-- insere (user_id = auth.uid()) e user_id/company_id não são editáveis.
CREATE POLICY "company members read subscription" ON public.subscriptions
  FOR SELECT TO authenticated USING (public.is_company_member(company_id));

DROP POLICY IF EXISTS "own opp all" ON public.opportunities;
CREATE POLICY "company members read opportunities" ON public.opportunities
  FOR SELECT TO authenticated USING (public.is_company_member(company_id));
CREATE POLICY "company members create opportunities" ON public.opportunities
  FOR INSERT TO authenticated
  WITH CHECK (public.is_company_member(company_id) AND user_id = auth.uid());
CREATE POLICY "company members update opportunities" ON public.opportunities
  FOR UPDATE TO authenticated
  USING (public.is_company_member(company_id))
  WITH CHECK (public.is_company_member(company_id));
CREATE POLICY "company members delete opportunities" ON public.opportunities
  FOR DELETE TO authenticated USING (public.is_company_member(company_id));
REVOKE UPDATE ON public.opportunities FROM authenticated;
GRANT UPDATE (name, contact, value, stage, next_action, updated_at)
  ON public.opportunities TO authenticated;

DROP POLICY IF EXISTS "own task all" ON public.tasks;
CREATE POLICY "company members read tasks" ON public.tasks
  FOR SELECT TO authenticated USING (public.is_company_member(company_id));
CREATE POLICY "company members create tasks" ON public.tasks
  FOR INSERT TO authenticated
  WITH CHECK (public.is_company_member(company_id) AND user_id = auth.uid());
CREATE POLICY "company members update tasks" ON public.tasks
  FOR UPDATE TO authenticated
  USING (public.is_company_member(company_id))
  WITH CHECK (public.is_company_member(company_id));
CREATE POLICY "company members delete tasks" ON public.tasks
  FOR DELETE TO authenticated USING (public.is_company_member(company_id));
REVOKE UPDATE ON public.tasks FROM authenticated;
GRANT UPDATE (title, due_date, done) ON public.tasks TO authenticated;

CREATE OR REPLACE FUNCTION public.get_effective_subscription() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  RETURN public.effective_subscription_for(auth.uid());
END $$;
REVOKE ALL ON FUNCTION public.get_effective_subscription() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_effective_subscription() TO authenticated;

CREATE OR REPLACE FUNCTION public.has_operational_access() RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE sub jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RETURN false; END IF;
  sub := public.effective_subscription_for(auth.uid());
  RETURN sub->>'plan_id' IN ('growth', 'pro') AND public.plan_state_is_live(sub);
END $$;
REVOKE ALL ON FUNCTION public.has_operational_access() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_operational_access() TO authenticated;

-- company_id informado precisa ser empresa do criador; ausente resolve para a
-- empresa ativa. Nunca aceita gravar na empresa de outra pessoa.
CREATE OR REPLACE FUNCTION public.set_company_id()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.company_id IS NULL THEN
    NEW.company_id := public.ensure_company_for(NEW.user_id);
  ELSIF NOT EXISTS (SELECT 1 FROM public.company_members
                    WHERE company_id = NEW.company_id AND user_id = NEW.user_id) THEN
    RAISE EXCEPTION 'Empresa inválida para esta conta.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;

-- Contatos/oportunidades por empresa. Limite NULL com plano vigente = sem
-- limite numérico publicado (não bloqueia); sem plano vigente bloqueia.
CREATE OR REPLACE FUNCTION public.enforce_opportunity_limit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  cid uuid;
  state jsonb;
  cap integer;
  test_plan text;
BEGIN
  IF NEW.company_id IS NULL THEN
    cid := public.ensure_company_for(NEW.user_id);
    NEW.company_id := cid;
  ELSIF EXISTS (SELECT 1 FROM public.company_members
                WHERE company_id = NEW.company_id AND user_id = NEW.user_id) THEN
    cid := NEW.company_id;
  ELSE
    RAISE EXCEPTION 'Empresa inválida para esta conta.' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('contacts:company:' || cid::text, 0));
  SELECT plan_id INTO test_plan FROM public.internal_test_accounts
    WHERE user_id = NEW.user_id AND enabled;
  IF FOUND THEN
    state := jsonb_build_object('plan_id', test_plan, 'status', 'active', 'current_period_end', NULL);
  ELSE
    state := public.company_plan_state(cid);
  END IF;
  IF NOT public.plan_state_is_live(state) THEN
    RAISE EXCEPTION 'Limite de contatos do plano atingido.' USING ERRCODE = 'P0001';
  END IF;
  SELECT contact_limit INTO cap FROM public.plan_limits WHERE id = state->>'plan_id';
  IF cap IS NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND OLD.company_id = cid THEN RETURN NEW; END IF;
  IF (SELECT count(*) FROM public.opportunities WHERE company_id = cid) >= cap THEN
    RAISE EXCEPTION 'Limite de contatos do plano atingido.' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;

-- Usuários/membros por empresa: bloqueia convite/adição acima do limite no
-- banco (vale também para inserção via service role). Sem plano vigente o
-- limite é 1 (só o dono); membros existentes nunca são removidos por downgrade.
CREATE OR REPLACE FUNCTION public.enforce_company_member_limit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  state jsonb;
  cap integer;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.company_id = NEW.company_id AND OLD.user_id = NEW.user_id THEN
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM public.company_members
             WHERE company_id = NEW.company_id AND user_id = NEW.user_id) THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('members:company:' || NEW.company_id::text, 0));
  state := public.company_plan_state(NEW.company_id);
  IF public.plan_state_is_live(state) THEN
    SELECT user_limit INTO cap FROM public.plan_limits WHERE id = state->>'plan_id';
  END IF;
  cap := COALESCE(cap, 1);
  IF (SELECT count(*) FROM public.company_members WHERE company_id = NEW.company_id) >= cap THEN
    RAISE EXCEPTION 'Limite de usuários do plano atingido.' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS enforce_company_member_limit ON public.company_members;
CREATE TRIGGER enforce_company_member_limit
  BEFORE INSERT OR UPDATE OF company_id, user_id ON public.company_members
  FOR EACH ROW EXECUTE FUNCTION public.enforce_company_member_limit();

-- Interações IA/mês por empresa, com idempotência por usuário+chave, expiração
-- de reservas abandonadas e enforcement de agentes existentes: matriz de
-- planos (ATHENA start/growth/pro; ETHAN e FOLLOW-UP growth/pro) e agent_limit
-- do catálogo (NULL = sem bloqueio numérico além da matriz).
DROP FUNCTION IF EXISTS public.reserve_ai_interaction(uuid, text);
CREATE FUNCTION public.reserve_ai_interaction(request_key uuid, content_hash text, agent_id text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  uid uuid := auth.uid();
  cid uuid;
  sub jsonb;
  cap integer;
  agent_cap integer;
  agent_rank integer;
  previous public.ai_requests%ROWTYPE;
  used integer;
  v_agent text := agent_id;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  IF content_hash IS NULL OR length(content_hash) <> 64 THEN RAISE EXCEPTION 'Invalid request'; END IF;
  IF v_agent IS NOT NULL AND v_agent NOT IN ('athena', 'ethan', 'follow-up') THEN
    RAISE EXCEPTION 'Invalid agent';
  END IF;
  cid := public.ensure_company_for(uid);
  PERFORM pg_advisory_xact_lock(hashtextextended('ai:company:' || cid::text, 0));
  sub := public.effective_subscription_for(uid);
  IF NOT public.plan_state_is_live(sub) THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'access', 'company_id', cid);
  END IF;
  IF v_agent IS NOT NULL THEN
    agent_rank := CASE v_agent WHEN 'athena' THEN 1 WHEN 'ethan' THEN 2 ELSE 3 END;
    IF (v_agent IN ('ethan', 'follow-up') AND sub->>'plan_id' NOT IN ('growth', 'pro'))
       OR (v_agent = 'athena' AND sub->>'plan_id' NOT IN ('start', 'growth', 'pro')) THEN
      RETURN jsonb_build_object('allowed', false, 'reason', 'agent', 'company_id', cid);
    END IF;
    SELECT agent_limit INTO agent_cap FROM public.plan_limits WHERE id = sub->>'plan_id';
    IF agent_cap IS NOT NULL AND agent_rank > agent_cap THEN
      RETURN jsonb_build_object('allowed', false, 'reason', 'agent', 'company_id', cid);
    END IF;
  END IF;
  UPDATE public.ai_requests SET status = 'expired'
    WHERE company_id = cid AND status = 'pending' AND created_at < now() - interval '2 minutes';
  SELECT * INTO previous FROM public.ai_requests WHERE user_id = uid AND request_id = request_key;
  IF FOUND THEN
    IF previous.fingerprint <> content_hash THEN
      RETURN jsonb_build_object('allowed', false, 'reason', 'conflict', 'company_id', cid);
    END IF;
    IF previous.status NOT IN ('expired', 'failed') THEN
      RETURN jsonb_build_object('allowed', false, 'reason', previous.status,
        'reply', previous.reply, 'company_id', previous.company_id);
    END IF;
  END IF;
  SELECT COALESCE((SELECT monthly_ai_interactions FROM public.plan_limits
                   WHERE id = sub->>'plan_id'), 0) INTO cap;
  SELECT count(*) INTO used FROM public.ai_requests
    WHERE company_id = cid
      AND period_start = date_trunc('month', now() AT TIME ZONE 'UTC')::date
      AND status IN ('pending', 'completed');
  IF used >= cap THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'limit', 'company_id', cid);
  END IF;
  IF previous.request_id IS NOT NULL THEN
    UPDATE public.ai_requests SET status = 'pending', reply = NULL, created_at = now(),
      company_id = cid, agent_id = v_agent,
      period_start = date_trunc('month', now() AT TIME ZONE 'UTC')::date
      WHERE user_id = uid AND request_id = request_key;
  ELSE
    INSERT INTO public.ai_requests(user_id, company_id, agent_id, request_id, fingerprint)
      VALUES (uid, cid, v_agent, request_key, content_hash);
  END IF;
  RETURN jsonb_build_object('allowed', true, 'company_id', cid);
END $$;
REVOKE ALL ON FUNCTION public.reserve_ai_interaction(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reserve_ai_interaction(uuid, text, text) TO authenticated, service_role;
COMMENT ON FUNCTION public.reserve_ai_interaction(uuid, text, text) IS
  'Reserva atômica da cota mensal de interações da empresa do usuário; conclusão e liberação exigem service role.';

-- Uso/limites da empresa ativa para a página de assinatura.
CREATE OR REPLACE FUNCTION public.get_account_plan_usage()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  uid uuid := auth.uid();
  sub jsonb;
  cid uuid;
  catalog public.plan_limits%ROWTYPE;
  period date := date_trunc('month', now() AT TIME ZONE 'UTC')::date;
  used integer;
  used_contacts integer;
  used_users integer;
  used_agents integer;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  sub := public.effective_subscription_for(uid);
  cid := NULLIF(sub->>'company_id', '')::uuid;
  SELECT * INTO catalog FROM public.plan_limits WHERE id = sub->>'plan_id';
  IF cid IS NOT NULL THEN
    SELECT count(*) INTO used FROM public.ai_requests
      WHERE company_id = cid AND period_start = period
        AND (status = 'completed' OR (status = 'pending' AND created_at >= now() - interval '2 minutes'));
    SELECT count(*) INTO used_contacts FROM public.opportunities WHERE company_id = cid;
    SELECT count(*) INTO used_users FROM public.company_members WHERE company_id = cid;
  ELSE
    SELECT count(*) INTO used FROM public.ai_requests
      WHERE user_id = uid AND period_start = period
        AND (status = 'completed' OR (status = 'pending' AND created_at >= now() - interval '2 minutes'));
    SELECT count(*) INTO used_contacts FROM public.opportunities WHERE user_id = uid;
    used_users := 1;
  END IF;
  IF public.plan_state_is_live(sub) THEN
    used_agents := CASE sub->>'plan_id' WHEN 'start' THEN 1 WHEN 'growth' THEN 3 WHEN 'pro' THEN 3 ELSE 0 END;
    IF catalog.agent_limit IS NOT NULL THEN
      used_agents := LEAST(used_agents, catalog.agent_limit);
    END IF;
  ELSE
    used_agents := 0;
  END IF;
  RETURN jsonb_build_object(
    'plan_id', sub->>'plan_id',
    'plan_name', catalog.name,
    'status', sub->>'status',
    'current_period_end', sub->>'current_period_end',
    'internal_test', COALESCE((sub->>'internal_test')::boolean, false),
    'company_id', cid,
    'company_name', (SELECT name FROM public.companies WHERE id = cid),
    'period_start', period,
    'used_interactions', used,
    'interaction_limit', catalog.monthly_ai_interactions,
    'remaining_interactions', CASE WHEN catalog.monthly_ai_interactions IS NULL THEN NULL
      ELSE GREATEST(catalog.monthly_ai_interactions - used, 0) END,
    'used_contacts', used_contacts,
    'contact_limit', catalog.contact_limit,
    'used_users', used_users,
    'user_limit', catalog.user_limit,
    'used_agents', used_agents,
    'agent_limit', catalog.agent_limit
  );
END $$;
REVOKE ALL ON FUNCTION public.get_account_plan_usage() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_account_plan_usage() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE cid uuid;
BEGIN
  INSERT INTO public.profiles (id, full_name)
    VALUES (new.id, new.raw_user_meta_data->>'full_name') ON CONFLICT DO NOTHING;
  cid := public.ensure_company_for(new.id);
  INSERT INTO public.subscriptions (user_id, company_id) VALUES (new.id, cid)
    ON CONFLICT DO NOTHING;
  RETURN new;
END $$;

-- Compra continua associada pelo e-mail verificado do comprador; a assinatura
-- ativada pertence à empresa própria dele (nunca à empresa de outra pessoa).
CREATE OR REPLACE FUNCTION public.process_kiwify_webhook(command jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  uid uuid; matched int; existing public.subscriptions%ROWTYPE;
  order_key text := command->>'order_id'; state text := command->>'status';
  sub_key text := command->>'subscription_id'; deadline timestamptz;
  event_key text; inserted uuid; terminal boolean;
BEGIN
  IF order_key IS NULL OR length(order_key) NOT BETWEEN 1 AND 200
    OR command->>'plan_id' NOT IN ('start','growth','pro')
    OR state NOT IN ('active','pending','past_due','canceled','refunded')
    OR command->>'email' IS NULL OR command->>'product_id' IS NULL THEN
    RAISE EXCEPTION 'invalid command';
  END IF;
  deadline := (command->>'period_end')::timestamptz;
  IF state = 'active' AND (deadline IS NULL OR deadline <= now()) THEN RAISE EXCEPTION 'invalid period'; END IF;
  SELECT count(*), (array_agg(id))[1] INTO matched, uid FROM auth.users
    WHERE lower(email) = lower(command->>'email') AND email_confirmed_at IS NOT NULL;
  IF matched <> 1 THEN RAISE EXCEPTION 'account association unavailable'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(uid::text, 0));
  SELECT * INTO existing FROM public.subscriptions WHERE user_id = uid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'subscription row unavailable'; END IF;
  event_key := order_key || ':' || state;
  SELECT EXISTS (SELECT 1 FROM public.billing_events
    WHERE provider = 'kiwify' AND user_id = uid AND
      ((payload->>'order_id' = order_key AND payload->>'status' IN ('refunded','canceled'))
       OR (sub_key IS NOT NULL AND payload->>'subscription_id' = sub_key AND payload->>'status' = 'canceled')))
    INTO terminal;
  INSERT INTO public.billing_events(provider,provider_event_id,event_type,user_id,payload)
    VALUES ('kiwify',event_key,command->>'event_type',uid,
      jsonb_build_object('order_id',order_key,'status',state,'product_id',command->>'product_id','subscription_id',sub_key,'period_end',deadline))
    ON CONFLICT (provider,provider_event_id) DO NOTHING RETURNING id INTO inserted;
  IF inserted IS NULL THEN RETURN jsonb_build_object('duplicate',true); END IF;
  IF state = 'active' AND NOT terminal AND
    (existing.provider IS NULL OR existing.provider = 'kiwify') AND
    (existing.current_period_end IS NULL OR deadline > existing.current_period_end) THEN
    UPDATE public.subscriptions SET plan_id=command->>'plan_id', status='active', provider='kiwify',
      provider_subscription_id=sub_key, provider_order_id=order_key,
      company_id=public.own_company_for(uid),
      current_period_end=deadline, updated_at=now() WHERE user_id=uid;
  ELSIF state IN ('canceled','refunded','past_due') AND existing.provider='kiwify' AND
    (existing.provider_order_id=order_key OR (state <> 'refunded' AND sub_key IS NOT NULL AND existing.provider_subscription_id=sub_key)) AND
    existing.status NOT IN ('refunded','canceled') THEN
    UPDATE public.subscriptions SET status=state, updated_at=now() WHERE user_id=uid;
  END IF;
  UPDATE public.billing_events SET processed_at=now() WHERE id=inserted;
  RETURN jsonb_build_object('processed',true);
END;
$$;
REVOKE ALL ON FUNCTION public.process_kiwify_webhook(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_kiwify_webhook(jsonb) TO service_role;
