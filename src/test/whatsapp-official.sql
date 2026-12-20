-- Rollback-only regression for the official WhatsApp channel (migration 0013).
-- Run manually with a privileged SQL session against the project database
-- after applying 0013. Synthetic UUIDs only; no Meta calls. Always ROLLBACK.
BEGIN;
INSERT INTO public.companies(id, name, created_by) VALUES
  ('00000000-0000-4000-8000-0000000000d1', 'Empresa WhatsApp Growth', '00000000-0000-4000-8000-0000000000b1'),
  ('00000000-0000-4000-8000-0000000000d2', 'Empresa WhatsApp Start', '00000000-0000-4000-8000-0000000000b2');
INSERT INTO public.company_members(company_id, user_id, role) VALUES
  ('00000000-0000-4000-8000-0000000000d1', '00000000-0000-4000-8000-0000000000b1', 'owner'),
  ('00000000-0000-4000-8000-0000000000d2', '00000000-0000-4000-8000-0000000000b2', 'owner');
INSERT INTO public.subscriptions(user_id, company_id, plan_id, status, current_period_end) VALUES
  ('00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-0000000000d1', 'growth', 'active', now() + interval '30 days'),
  ('00000000-0000-4000-8000-0000000000b2', '00000000-0000-4000-8000-0000000000d2', 'start', 'active', now() + interval '30 days');
INSERT INTO public.wa_channels(company_id, status, phone_number_id, waba_id, access_token_ciphertext) VALUES
  ('00000000-0000-4000-8000-0000000000d1', 'ativo', '111222333', '999888777', 'v1.fake.fake.fake');

DO $$
DECLARE r jsonb; key uuid := gen_random_uuid();
BEGIN
  -- Official access: GROWTH allowed, START denied (simulator only).
  r := public.company_whatsapp_access('00000000-0000-4000-8000-0000000000d1');
  IF r->>'allowed' <> 'true' THEN RAISE EXCEPTION 'growth official access denied: %', r; END IF;
  r := public.company_whatsapp_access('00000000-0000-4000-8000-0000000000d2');
  IF r->>'allowed' <> 'false' THEN RAISE EXCEPTION 'start official access allowed: %', r; END IF;

  -- Quota reservation is idempotent by inbound message and plan-gated.
  r := public.reserve_whatsapp_ai_interaction(
    '00000000-0000-4000-8000-0000000000d1', key, repeat('a', 64));
  IF r->>'allowed' <> 'true' THEN RAISE EXCEPTION 'growth reservation failed: %', r; END IF;
  r := public.reserve_whatsapp_ai_interaction(
    '00000000-0000-4000-8000-0000000000d1', key, repeat('a', 64));
  IF r->>'reason' <> 'pending' THEN RAISE EXCEPTION 'idempotent replay failed: %', r; END IF;
  r := public.reserve_whatsapp_ai_interaction(
    '00000000-0000-4000-8000-0000000000d2', gen_random_uuid(), repeat('b', 64));
  IF r->>'reason' <> 'agent' THEN RAISE EXCEPTION 'start reservation not plan-gated: %', r; END IF;

  -- Token column is never readable/writable by authenticated.
  IF has_column_privilege('authenticated', 'public.wa_channels', 'access_token_ciphertext', 'SELECT')
     OR has_column_privilege('authenticated', 'public.wa_channels', 'access_token_ciphertext', 'INSERT')
     OR has_column_privilege('authenticated', 'public.wa_channels', 'access_token_ciphertext', 'UPDATE')
  THEN RAISE EXCEPTION 'authenticated can access the token column'; END IF;
  IF NOT has_column_privilege('authenticated', 'public.wa_channels', 'status', 'SELECT')
  THEN RAISE EXCEPTION 'authenticated lost channel status read'; END IF;

  -- Server-only functions are not executable by authenticated/anon.
  IF has_function_privilege('authenticated',
       'public.reserve_whatsapp_ai_interaction(uuid,uuid,text)', 'EXECUTE')
     OR has_function_privilege('anon',
       'public.company_whatsapp_access(uuid)', 'EXECUTE')
  THEN RAISE EXCEPTION 'server-only WhatsApp function is executable by clients'; END IF;
END $$;

ROLLBACK;
