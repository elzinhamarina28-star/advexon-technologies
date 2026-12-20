-- Rollback-only regression of the REAL function, using an existing confirmed account.
-- Does not create accounts or call payment providers. Run manually with a privileged
-- SQL session; never remove BEGIN/ROLLBACK. May temporarily lock that account.
-- Covers: pending -> active, duplicate delivery, cancel keeps paid period,
-- refund after cancel revokes, refunded-order replay cannot reactivate,
-- buyer without account is recorded as pending association (no ghost access).
BEGIN;
DO $$
DECLARE uid uuid; mail text; command jsonb; result jsonb; actual text;
BEGIN
  SELECT id,email INTO uid,mail FROM auth.users WHERE email_confirmed_at IS NOT NULL LIMIT 1;
  IF uid IS NULL THEN RAISE EXCEPTION 'blocked: no confirmed account'; END IF;
  UPDATE public.subscriptions SET provider=NULL, status='inactive', current_period_end=NULL,
    provider_order_id=NULL, provider_subscription_id=NULL WHERE user_id=uid;
  command := jsonb_build_object('order_id','rollback-regression-order','event_type','compra_aprovada',
    'email',mail,'product_id','rollback-product','plan_id','growth','status','active',
    'subscription_id','rollback-subscription','period_end','2099-11-01T12:00:00Z');

  -- Pix/boleto first: pending, no access granted.
  PERFORM public.process_kiwify_webhook(command ||
    '{"event_type":"pix_gerado","status":"pending","period_end":null}'::jsonb);
  SELECT status INTO actual FROM public.subscriptions WHERE user_id=uid;
  IF actual <> 'pending' THEN RAISE EXCEPTION 'pending failed'; END IF;

  PERFORM public.process_kiwify_webhook(command);
  SELECT status INTO actual FROM public.subscriptions WHERE user_id=uid;
  IF actual <> 'active' THEN RAISE EXCEPTION 'approval failed'; END IF;
  result := public.process_kiwify_webhook(command);
  IF result->>'duplicate' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'duplicate failed'; END IF;

  -- Cancel keeps access until the paid period end.
  PERFORM public.process_kiwify_webhook(command ||
    '{"event_type":"subscription_canceled","status":"canceled"}'::jsonb);
  SELECT status INTO actual FROM public.subscriptions WHERE user_id=uid;
  IF actual <> 'canceled' THEN RAISE EXCEPTION 'cancel failed'; END IF;

  -- Refund after cancel revokes immediately; approval replay cannot reactivate.
  PERFORM public.process_kiwify_webhook(command || '{"event_type":"compra_reembolsada","status":"refunded"}'::jsonb);
  PERFORM public.process_kiwify_webhook(command);
  SELECT status INTO actual FROM public.subscriptions WHERE user_id=uid;
  IF actual <> 'refunded' THEN RAISE EXCEPTION 'refund/replay failed'; END IF;
  IF (SELECT count(*) FROM public.billing_events WHERE provider='kiwify' AND payload->>'order_id'='rollback-regression-order') <> 4 THEN
    RAISE EXCEPTION 'order transition deduplication failed';
  END IF;

  -- Buyer without an account: recorded as pending association, nothing created.
  result := public.process_kiwify_webhook(command || jsonb_build_object(
    'order_id','rollback-no-account-order','email','sem-conta-rollback@exemplo.invalid'));
  IF result->>'pending_association' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'pending association failed';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.billing_events
      WHERE provider='kiwify' AND provider_event_id='rollback-no-account-order:active'
        AND user_id IS NULL AND processed_at IS NULL) THEN
    RAISE EXCEPTION 'pending association not recorded';
  END IF;
END $$;
ROLLBACK;
