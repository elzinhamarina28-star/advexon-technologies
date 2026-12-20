-- Bloco 5: WhatsApp oficial (webhook Meta + Embedded Signup) preparado.
-- O token do cliente fica criptografado (AES-GCM no servidor) em coluna que o
-- papel authenticated NUNCA lê nem escreve: grants passam a ser por coluna e
-- select('*') autenticado em wa_channels deixa de ser usado no código.
-- Sem esta migração aplicada, o canal oficial não ativa (erro tratado no
-- servidor) e o simulador continua funcionando como antes.

ALTER TABLE public.wa_channels
  ADD COLUMN IF NOT EXISTS access_token_ciphertext text,
  ADD COLUMN IF NOT EXISTS token_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS connection_error text
    CHECK (connection_error IS NULL OR length(connection_error) <= 500),
  ADD COLUMN IF NOT EXISTS connected_at timestamptz,
  ADD COLUMN IF NOT EXISTS disconnected_at timestamptz;

-- Status honestos da conexão oficial: simulado (padrão), pendente (signup em
-- andamento), ativo (verificado na Meta), erro (falha registrada) e
-- desconectado (revogado pela empresa).
ALTER TABLE public.wa_channels DROP CONSTRAINT IF EXISTS wa_channels_status_check;
ALTER TABLE public.wa_channels
  ADD CONSTRAINT wa_channels_status_check
  CHECK (status IN ('simulado', 'pendente', 'ativo', 'erro', 'desconectado'));

-- Um WABA/número oficial pertence a uma única empresa por vez.
CREATE UNIQUE INDEX IF NOT EXISTS wa_channels_waba_id_uidx
  ON public.wa_channels (waba_id) WHERE waba_id IS NOT NULL;
-- phone_number_id já é UNIQUE desde a 0007.

-- Janela de atendimento de 24h: última mensagem recebida do cliente.
ALTER TABLE public.wa_conversations
  ADD COLUMN IF NOT EXISTS last_inbound_at timestamptz;
UPDATE public.wa_conversations c
SET last_inbound_at = m.max_at
FROM (SELECT conversation_id, max(created_at) AS max_at
      FROM public.wa_messages WHERE direction = 'in' GROUP BY conversation_id) m
WHERE m.conversation_id = c.id AND c.last_inbound_at IS NULL;

-- Entrega oficial da resposta: estado, id retornado pela Meta (wamid) e erro
-- classificado/sanitizado. external_id continua sendo a chave de idempotência
-- interna (ai:<mensagem recebida>); provider_message_id casa com os statuses.
ALTER TABLE public.wa_messages
  ADD COLUMN IF NOT EXISTS provider_message_id text,
  ADD COLUMN IF NOT EXISTS delivery_status text
    CHECK (delivery_status IS NULL OR delivery_status IN
      ('pendente', 'enviando', 'enviado', 'entregue', 'lido', 'falhou', 'sem_envio')),
  ADD COLUMN IF NOT EXISTS delivery_error text
    CHECK (delivery_error IS NULL OR length(delivery_error) <= 500),
  ADD COLUMN IF NOT EXISTS delivery_updated_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS wa_messages_provider_uidx
  ON public.wa_messages (company_id, provider_message_id)
  WHERE provider_message_id IS NOT NULL;

-- Segredo nunca legível/gravável por authenticated: revoga o grant de tabela
-- e concede somente as colunas de configuração/estado público do canal.
REVOKE SELECT, INSERT, UPDATE ON public.wa_channels FROM authenticated;
GRANT SELECT (company_id, status, phone_number_id, waba_id, display_phone,
  ai_enabled, prompt, business_hours, business_address, knowledge_base,
  handoff_message, connection_error, connected_at, disconnected_at, updated_at)
  ON public.wa_channels TO authenticated;
GRANT INSERT (company_id, status, ai_enabled, prompt, business_hours,
  business_address, knowledge_base, handoff_message, updated_at)
  ON public.wa_channels TO authenticated;
GRANT UPDATE (ai_enabled, prompt, business_hours, business_address,
  knowledge_base, handoff_message, updated_at)
  ON public.wa_channels TO authenticated;
-- service_role mantém ALL (0007): só o servidor lê/escreve o token cifrado.

-- Plano da empresa para o webhook oficial (sem sessão de usuário): somente
-- service_role. Reusa company_plan_state (0010), que já resolve teste interno
-- do dono e assinatura da empresa.
CREATE OR REPLACE FUNCTION public.company_whatsapp_access(_company uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE state jsonb;
BEGIN
  IF _company IS NULL THEN RETURN jsonb_build_object('allowed', false, 'reason', 'company'); END IF;
  state := public.company_plan_state(_company);
  RETURN jsonb_build_object(
    'allowed', public.plan_state_is_live(state)
      AND COALESCE(state->>'plan_id' IN ('growth', 'pro'), false),
    'plan_id', state->>'plan_id',
    'status', state->>'status',
    'current_period_end', state->'current_period_end',
    'owner_user_id', state->>'owner_user_id');
END $$;
REVOKE ALL ON FUNCTION public.company_whatsapp_access(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.company_whatsapp_access(uuid) TO service_role;

-- Reserva de cota da Athena no canal oficial: mesma contabilidade da 0010
-- (cota mensal por empresa, idempotência pela mensagem recebida, expiração de
-- pendentes), mas sem auth.uid() e exigindo o entitlement do canal oficial
-- (whatsapp:attendant = GROWTH/PRO; START usa só o simulador).
CREATE OR REPLACE FUNCTION public.reserve_whatsapp_ai_interaction(
  _company uuid, request_key uuid, content_hash text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  state jsonb;
  owner_id uuid;
  cap integer;
  previous public.ai_requests%ROWTYPE;
  used integer;
BEGIN
  IF _company IS NULL OR request_key IS NULL THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'company');
  END IF;
  IF content_hash IS NULL OR length(content_hash) <> 64 THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'conflict');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('ai:company:' || _company::text, 0));
  state := public.company_plan_state(_company);
  owner_id := NULLIF(state->>'owner_user_id', '')::uuid;
  IF owner_id IS NULL THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'company');
  END IF;
  IF NOT public.plan_state_is_live(state) THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'access',
      'company_id', _company, 'owner_user_id', owner_id);
  END IF;
  IF state->>'plan_id' NOT IN ('growth', 'pro') THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'agent',
      'company_id', _company, 'owner_user_id', owner_id);
  END IF;
  UPDATE public.ai_requests SET status = 'expired'
    WHERE company_id = _company AND status = 'pending'
      AND created_at < now() - interval '2 minutes';
  SELECT * INTO previous FROM public.ai_requests
    WHERE user_id = owner_id AND request_id = request_key;
  IF FOUND THEN
    IF previous.company_id IS DISTINCT FROM _company OR previous.fingerprint <> content_hash THEN
      RETURN jsonb_build_object('allowed', false, 'reason', 'conflict',
        'company_id', _company, 'owner_user_id', owner_id);
    END IF;
    IF previous.status NOT IN ('expired', 'failed') THEN
      RETURN jsonb_build_object('allowed', false, 'reason', previous.status,
        'reply', previous.reply, 'company_id', _company, 'owner_user_id', owner_id);
    END IF;
  END IF;
  SELECT COALESCE((SELECT monthly_ai_interactions FROM public.plan_limits
                   WHERE id = state->>'plan_id'), 0) INTO cap;
  SELECT count(*) INTO used FROM public.ai_requests
    WHERE company_id = _company
      AND period_start = date_trunc('month', now() AT TIME ZONE 'UTC')::date
      AND status IN ('pending', 'completed');
  IF used >= cap THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'limit',
      'company_id', _company, 'owner_user_id', owner_id);
  END IF;
  IF previous.request_id IS NOT NULL THEN
    UPDATE public.ai_requests SET status = 'pending', reply = NULL, created_at = now(),
      company_id = _company, agent_id = 'athena',
      period_start = date_trunc('month', now() AT TIME ZONE 'UTC')::date
      WHERE user_id = owner_id AND request_id = request_key;
  ELSE
    INSERT INTO public.ai_requests(user_id, company_id, agent_id, request_id, fingerprint)
      VALUES (owner_id, _company, 'athena', request_key, content_hash);
  END IF;
  RETURN jsonb_build_object('allowed', true, 'company_id', _company, 'owner_user_id', owner_id);
END $$;
REVOKE ALL ON FUNCTION public.reserve_whatsapp_ai_interaction(uuid, uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_whatsapp_ai_interaction(uuid, uuid, text)
  TO service_role;
COMMENT ON FUNCTION public.reserve_whatsapp_ai_interaction(uuid, uuid, text) IS
  'Reserva atômica da cota da Athena no WhatsApp oficial (GROWTH/PRO), somente service role.';
