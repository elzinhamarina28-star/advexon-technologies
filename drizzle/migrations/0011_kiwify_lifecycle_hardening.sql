-- Bloco 2: ciclo de vida Kiwify completo e seguro no banco.
-- Substitui process_kiwify_webhook (0003/0010) mantendo as garantias:
-- associação somente a exatamente uma conta existente com e-mail confirmado,
-- assinatura na empresa própria do comprador, idempotência por pedido+status
-- e RPC restrita a service_role. Correções desta versão:
--  * comprador sem conta (ou e-mail ambíguo): evento registrado como
--    pendência (billing_events sem user_id/processed_at), nada é ativado e
--    nenhuma conta fantasma é criada; a reentrega após o cadastro associa e
--    processa o mesmo evento;
--  * reembolso/chargeback revoga mesmo após cancelamento;
--  * cancelamento mantém acesso até o fim do período pago (usa o maior
--    period_end conhecido) e renovação/reativação com período posterior não
--    é bloqueada por cancelamento antigo da mesma assinatura;
--  * evento antigo (período anterior ao vigente) não sobrescreve estado novo;
--  * Pix/boleto/recusada marca "pending" só para quem não tem assinatura
--    vigente, sem rebaixar quem já paga.

CREATE INDEX IF NOT EXISTS billing_events_kiwify_order_idx
  ON public.billing_events ((payload->>'order_id')) WHERE provider = 'kiwify';
CREATE INDEX IF NOT EXISTS billing_events_kiwify_subscription_idx
  ON public.billing_events ((payload->>'subscription_id')) WHERE provider = 'kiwify';

CREATE OR REPLACE FUNCTION public.process_kiwify_webhook(command jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  uid uuid; matched int; existing public.subscriptions%ROWTYPE;
  order_key text := command->>'order_id'; state text := command->>'status';
  sub_key text := command->>'subscription_id'; deadline timestamptz;
  event_key text; event_id uuid; event_processed timestamptz;
  terminal boolean; applied boolean := false; event_payload jsonb;
BEGIN
  IF order_key IS NULL OR length(order_key) NOT BETWEEN 1 AND 200
    OR command->>'plan_id' NOT IN ('start','growth','pro')
    OR state NOT IN ('active','pending','past_due','canceled','refunded')
    OR command->>'email' IS NULL OR length(command->>'email') NOT BETWEEN 3 AND 254
    OR command->>'product_id' IS NULL OR length(command->>'product_id') NOT BETWEEN 1 AND 200
    OR (sub_key IS NOT NULL AND length(sub_key) NOT BETWEEN 1 AND 200) THEN
    RAISE EXCEPTION 'invalid command';
  END IF;
  BEGIN
    deadline := (command->>'period_end')::timestamptz;
  EXCEPTION WHEN others THEN
    RAISE EXCEPTION 'invalid period';
  END;
  -- Ativação exige período futuro confirmado; nunca acesso sem prazo.
  IF state = 'active' AND (deadline IS NULL OR deadline <= now()) THEN
    RAISE EXCEPTION 'invalid period';
  END IF;

  -- Serializa entregas do mesmo pedido (inclusive reentregas concorrentes).
  PERFORM pg_advisory_xact_lock(hashtextextended('kiwify-order:' || order_key, 0));
  event_key := order_key || ':' || state;
  event_payload := jsonb_build_object(
    'order_id', order_key, 'status', state, 'product_id', command->>'product_id',
    'subscription_id', sub_key, 'period_end', deadline,
    -- E-mail do comprador guardado só nesta tabela service-role para permitir
    -- associação/reprocessamento manual da pendência; nunca exposto ao cliente.
    'email', lower(command->>'email'),
    'pending_reason', command->>'pending_reason');

  SELECT count(*), (array_agg(id))[1] INTO matched, uid FROM auth.users
    WHERE lower(email) = lower(command->>'email') AND email_confirmed_at IS NOT NULL;

  IF matched <> 1 THEN
    -- Sem conta confirmada (ou e-mail duplicado): registra a pendência e não
    -- ativa nada. A reentrega do webhook reprocessa quando a conta existir.
    INSERT INTO public.billing_events(provider, provider_event_id, event_type, user_id, payload)
      VALUES ('kiwify', event_key, command->>'event_type', NULL,
        event_payload || jsonb_build_object('association',
          CASE WHEN matched = 0 THEN 'no_account' ELSE 'ambiguous_account' END))
      ON CONFLICT (provider, provider_event_id) DO NOTHING;
    RETURN jsonb_build_object('pending_association', true, 'recorded', true);
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(uid::text, 0));
  SELECT * INTO existing FROM public.subscriptions WHERE user_id = uid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'subscription row unavailable'; END IF;

  -- Um pedido emite transições legítimas distintas (aprovação E reembolso):
  -- deduplica por pedido+status. Evento antes pendente de associação
  -- (processed_at NULL) é reaproveitado e processado agora.
  SELECT id, processed_at INTO event_id, event_processed FROM public.billing_events
    WHERE provider = 'kiwify' AND provider_event_id = event_key FOR UPDATE;
  IF event_id IS NOT NULL AND event_processed IS NOT NULL THEN
    RETURN jsonb_build_object('duplicate', true);
  END IF;
  IF event_id IS NULL THEN
    INSERT INTO public.billing_events(provider, provider_event_id, event_type, user_id, payload)
      VALUES ('kiwify', event_key, command->>'event_type', uid, event_payload)
      RETURNING id INTO event_id;
  ELSE
    UPDATE public.billing_events
      SET user_id = uid, event_type = command->>'event_type', payload = event_payload
      WHERE id = event_id;
  END IF;

  IF state = 'active' THEN
    -- Reembolso deste pedido bloqueia a aprovação dele para sempre.
    -- Cancelamento da mesma assinatura só bloqueia períodos até o fim do
    -- período cancelado; renovação/reativação posterior volta a ativar.
    SELECT EXISTS (SELECT 1 FROM public.billing_events
      WHERE provider = 'kiwify' AND id <> event_id AND (
        (payload->>'order_id' = order_key AND payload->>'status' = 'refunded')
        OR (payload->>'status' = 'canceled'
            AND (payload->>'order_id' = order_key
                 OR (sub_key IS NOT NULL AND payload->>'subscription_id' = sub_key
                     AND (payload->>'period_end')::timestamptz >= deadline)))))
      INTO terminal;
    IF NOT terminal
      AND (existing.provider IS NULL OR existing.provider = 'kiwify')
      AND (existing.current_period_end IS NULL
           OR deadline >= existing.current_period_end
           OR existing.status IN ('inactive','pending','refunded')) THEN
      UPDATE public.subscriptions SET plan_id = command->>'plan_id', status = 'active',
        provider = 'kiwify', provider_subscription_id = sub_key,
        provider_order_id = order_key, company_id = public.own_company_for(uid),
        current_period_end = deadline, updated_at = now() WHERE user_id = uid;
      applied := true;
    END IF;

  ELSIF state = 'pending' THEN
    -- Pix/boleto/recusada ou aprovação sem vigência: mostra pendência sem
    -- conceder acesso e sem rebaixar assinatura vigente/cancelada no prazo.
    IF (existing.provider IS NULL OR existing.provider = 'kiwify')
      AND (existing.status IN ('inactive','pending')
           OR (existing.status IN ('refunded','expired')
               AND existing.provider_order_id IS DISTINCT FROM order_key)) THEN
      UPDATE public.subscriptions SET plan_id = command->>'plan_id', status = 'pending',
        provider = 'kiwify', provider_order_id = order_key,
        provider_subscription_id = COALESCE(sub_key, existing.provider_subscription_id),
        company_id = public.own_company_for(uid), updated_at = now() WHERE user_id = uid;
      applied := true;
    END IF;

  ELSIF state = 'past_due' THEN
    IF existing.provider = 'kiwify'
      AND (existing.provider_order_id = order_key
           OR (sub_key IS NOT NULL AND existing.provider_subscription_id = sub_key))
      AND existing.status IN ('active','pending','past_due')
      AND (deadline IS NULL OR existing.current_period_end IS NULL
           OR deadline >= existing.current_period_end) THEN
      UPDATE public.subscriptions SET status = 'past_due', updated_at = now() WHERE user_id = uid;
      applied := true;
    END IF;

  ELSIF state = 'canceled' THEN
    IF existing.provider = 'kiwify'
      AND (existing.provider_order_id = order_key
           OR (sub_key IS NOT NULL AND existing.provider_subscription_id = sub_key))
      AND existing.status IN ('active','past_due','pending')
      AND (deadline IS NULL OR existing.current_period_end IS NULL
           OR deadline >= existing.current_period_end) THEN
      -- Acesso mantido até o fim do período já pago (o maior prazo conhecido).
      UPDATE public.subscriptions SET status = 'canceled',
        current_period_end = GREATEST(existing.current_period_end, deadline),
        updated_at = now() WHERE user_id = uid;
      applied := true;
    END IF;

  ELSIF state = 'refunded' THEN
    -- Reembolso/chargeback do pedido vigente revoga na hora, inclusive após
    -- cancelamento. Pedido antigo já substituído por renovação não revoga.
    IF existing.provider = 'kiwify'
      AND existing.provider_order_id = order_key
      AND existing.status <> 'refunded' THEN
      UPDATE public.subscriptions SET status = 'refunded', updated_at = now() WHERE user_id = uid;
      applied := true;
    END IF;
  END IF;

  UPDATE public.billing_events SET processed_at = now() WHERE id = event_id;
  RETURN jsonb_build_object('processed', true, 'applied', applied, 'status', state);
END;
$$;
REVOKE ALL ON FUNCTION public.process_kiwify_webhook(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_kiwify_webhook(jsonb) TO service_role;
