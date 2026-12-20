# WhatsApp Business Platform — configuração da ADVEXON

## Estado (Bloco 5: código preparado, Meta ainda não conectada)

Código publicado **não** significa Meta aprovada/conectada. Hoje:

- A caixa de entrada e o simulador da Athena funcionam (START/GROWTH/PRO).
- O webhook oficial, o Embedded Signup e o envio pela Graph API estão
  **preparados no código e desligados** até as variáveis abaixo existirem e a
  Meta aprovar o app. Sem variáveis, tudo recusa com segurança e a tela
  Configurar atendimento mostra "Conexão oficial: em configuração".
- O canal oficial (número real da empresa) exige plano **GROWTH ou PRO** com
  acesso ativo (`whatsapp:attendant`). START usa somente o simulador.

## O que o código já faz

- **Webhook** `GET/POST /api/public/webhooks/whatsapp`: GET valida
  `hub.mode`/`hub.verify_token`/`hub.challenge` em tempo constante; POST exige
  `X-Hub-Signature-256` (HMAC SHA-256 com `META_APP_SECRET` sobre os bytes
  originais), corpo limitado a 512 KiB e JSON válido, antes de qualquer acesso
  ao banco. Sem segredo configurado, recusa (503) sem processar.
- **Roteamento por empresa**: `phone_number_id` encontra o canal `ativo` dono;
  número desconhecido/inativo é ignorado (sem fallback para outra empresa).
  Texto, botão/interativo, mídia, localização, reação, tipos desconhecidos,
  statuses de entrega e ecos do app comercial são tratados sem quebrar;
  somente texto/botão/interativo acionam a Athena.
- **Persistência idempotente** em `wa_contacts`/`wa_conversations`/`wa_messages`
  pelo `external_id` (mesma ingestão do simulador), com nome/timestamp da Meta
  quando presentes. Reentrega da Meta não duplica mensagem, cota nem resposta;
  ela retoma uma entrega pendente/falha.
- **Atendente igual ao simulador**: regras locais gratuitas, Gemini com cota
  mensal da empresa (reserva atômica `reserve_whatsapp_ai_interaction`,
  migração 0013), IA desligada/conversa assumida/handoff respeitados, sem
  plano GROWTH/PRO não há resposta automática (a mensagem fica na caixa).
- **Envio oficial** pela Graph API (`POST /{phone_number_id}/messages`) com o
  token do canal, somente dentro da janela de 24h da última mensagem do
  cliente. Fora da janela, sem token ou com erro da Meta, a resposta fica
  registrada como `sem_envio`/`falhou` com o motivo — nunca fingimos envio.
  Modelo aprovado fora da janela existe como função explícita
  (`sendOfficialTemplate`), mas não substitui automaticamente a resposta da
  Athena (conteúdo diferente não é marcado como enviado). Statuses
  `sent/delivered/read/failed` atualizam a entrega sem regredir.
- **Embedded Signup** em Configurar atendimento: o botão "Conectar WhatsApp"
  só aparece com as variáveis públicas configuradas, para o proprietário, com
  plano GROWTH/PRO. O navegador envia ao servidor apenas o código curto, os
  ids da sessão da Meta e o PIN de verificação em duas etapas (6 dígitos,
  usado só no registro do número, nunca salvo). O servidor valida
  sessão/proprietário/plano, troca o código por token, confere app/escopos
  (`debug_token`), confirma que o número pertence ao WABA, inscreve o webhook
  (`subscribed_apps`), registra o número (`register`) e só então marca o canal
  `ativo`. Falha em qualquer etapa marca `erro` com o motivo sanitizado.
- **Token do cliente criptografado** em repouso (AES-256-GCM,
  `INTEGRATION_TOKEN_ENCRYPTION_KEY`), em coluna que o papel `authenticated`
  não lê nem escreve (grants por coluna, migração 0013). Nunca retorna ao
  navegador nem aparece em logs. Desconectar cancela a inscrição do webhook e
  apaga token/ids localmente (o número continua registrado na Meta).
- **Migração 0013** (`drizzle/migrations/0013_whatsapp_official.sql`): token
  cifrado/status/erro da conexão, janela de 24h (`last_inbound_at`), entrega
  (`provider_message_id`, `delivery_status`…), unicidade WABA/número e funções
  server-only de plano/cota. Sem ela aplicada, o canal oficial não ativa e o
  simulador continua funcionando.

## Variáveis (sem valores aqui; cadastrar só no ambiente)

Servidor apenas (nunca no navegador/Git):

- `WHATSAPP_VERIFY_TOKEN` — valor aleatório próprio do GET de verificação;
  o mesmo valor vai no campo Verify Token do webhook no painel da Meta.
- `META_APP_SECRET` — App Secret do app Meta (assinatura do webhook + troca
  do código do Embedded Signup).
- `META_APP_ID` — ID do app Meta (o mesmo do `VITE_META_APP_ID`).
- `INTEGRATION_TOKEN_ENCRYPTION_KEY` — 32 bytes em base64 ou 64 caracteres
  hex; gera-se uma vez e guarda-se no cofre de segredos. Trocar a chave exige
  reconectar os canais.
- `META_GRAPH_API_VERSION` — opcional (padrão `v23.0`); confirme a versão
  vigente no painel da Meta antes de ativar.
- `WHATSAPP_ACCESS_TOKEN` + `WHATSAPP_PHONE_NUMBER_ID` — opcionais, somente
  para o número de teste da Meta: o token do ambiente só é usado se o
  `phone_number_id` do canal for exatamente o configurado.

Públicas (navegador; são identificadores, não segredos):

- `VITE_META_APP_ID` — ID do app Meta.
- `VITE_WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID` — ID da configuração de Facebook
  Login for Business com Embedded Signup.
- `VITE_META_GRAPH_API_VERSION` — opcional, mesma versão do servidor.

## URL de callback do webhook

`https://advexon.tech/api/public/webhooks/whatsapp`
(cadastrar no app Meta, campo `messages`, com o mesmo `WHATSAPP_VERIFY_TOKEN`).

## Dependências exatas da Elza/Meta (nesta ordem)

1. Aplicar as migrações 0010–0013 no Supabase hospedado (não verificável a
   partir do ambiente de código).
2. Business Manager verificado da ADVEXON.
3. App na Meta for Developers com o produto WhatsApp; virar Tech Provider
   (ou parceiro) e criar a configuração de Embedded Signup (gera o
   `config_id`), com domínios permitidos/redirect URIs do domínio publicado.
4. App Review com acesso avançado a `whatsapp_business_messaging` e
   `whatsapp_business_management` (pode levar dias/semanas e ser recusado;
   antes disso, só números de teste).
5. Número/WABA do cliente (ou número de teste da Meta para o piloto) e forma
   de pagamento cadastrada na Meta (conversas são cobradas pela Meta).
6. Cadastrar os segredos/variáveis acima no ambiente publicado e o webhook
   (URL + verify token + campo `messages`) no painel da Meta.
7. Piloto real: conectar um número, receber mensagem real, conferir resposta
   da Athena, entrega/status, janela de 24h e custo/cota. Só depois disso
   declarar o WhatsApp oficial funcionando.

## Validação no código

Testes com fixtures/mocks (nenhuma chamada real à Meta):
`src/features/whatsapp/whatsapp-official.test.ts` cobre GET válido/inválido/
sem env, assinatura válida/inválida/sem segredo, corpo grande, repetição,
número desconhecido/inativo/sem plano, texto/não-texto/status/eco,
isolamento por empresa, handoff, sender sucesso/erro/janela/sem token,
criptografia, Embedded Signup sem env, proprietário/plano, troca de código
mock, falha da Meta sem ativar, desconexão e segredo não exposto.
Regressão SQL (rollback) em `src/test/whatsapp-official.sql`.
