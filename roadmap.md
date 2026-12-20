## Fase 1 — conta, dados reais, planos e documentos
- [ ] Confirmar cadastro, login, logout e recuperação com o provedor ativo; fluxo real de e-mail depende de conta e caixa de entrada autorizadas. (Fluxos habilitados no código; falta o teste real de e-mail com conta autorizada.)
- [x] Painel autenticado com conversas, oportunidades, follow-ups e tarefas reais; demonstrações continuam somente nas páginas públicas.
- [x] Catálogo de limites START/GROWTH/PRO no banco, plano inicial sem assinatura ativa e contador mensal de interações (exibido na página de assinatura).
- [x] Termos de Uso, Política de Privacidade e Política de Cancelamento com links no rodapé, sem alterar o tema.
- [x] Testes, compilação e verificação das páginas públicas; sem publicação.

## Próximas fases do plano aprovado
1. Cotas por empresa (concluídas no código, migração 0010 — ver Bloco 1 abaixo) e pagamentos Kiwify preparados no código (Bloco 2 abaixo); validação com entrega real pendente de segredos/cadastro na Kiwify.
2. Caixa de entrada e simulador de atendimento Athena (concluídos no código — ver Bloco 3 abaixo).
3. Atendente Gemini real: código pronto com cotas e idempotência (Bloco 3); validação com a chave real é externa.
4. Webhook oficial preparado e desligado até configuração.
5. Embedded Signup/WhatsApp Cloud API, condicionados à configuração e aprovação da Meta.
6. Piloto, acompanhamento de custos e extras opcionais.

- [ ] Multiempresa + atendente WhatsApp (plano aprovado 24/10): migração 0007 (empresas/membros/inbox), caixa de entrada e simulador completos no Bloco 3 (migração 0012). Cotas por empresa implementadas no Bloco 1 (migração 0010). A resposta IA pelo webhook oficial, Embedded Signup e envio Graph API permanecem por implementar e dependem também da configuração/aprovação Meta.

## Bloco 1 — cotas por empresa (código)
- [x] Migração 0010: `subscriptions.company_id` e `ai_requests.company_id/agent_id` com backfill (assinatura pessoal → empresa própria do comprador; uso/registros → empresa ativa), FKs, índices, RLS por empresa em oportunidades/tarefas/assinatura e locks de concorrência por empresa.
- [x] Enforcement por empresa no banco/servidor: interações IA/mês (idempotência e expiração de reservas preservadas), contatos/oportunidades (NULL = sem limite numérico publicado, nunca zero para plano ativo; sem assinatura sem acesso pago), usuários/membros (trigger bloqueia acima do limite, inclusive via service role) e agentes existentes ATHENA/ETHAN/FOLLOW-UP (matriz de planos + `agent_limit`). Membro convidado opera na empresa pagante e compartilha a mesma cota; outra empresa não lê nem consome cota alheia.
- [x] UI sem mudança de estilo: assinatura mostra uso/limites da empresa (interações, contatos, usuários, agentes) com avisos de limite; Vendas/Organização/Dashboard/Equipe IA por empresa; conta "Sem assinatura" preservada. Não existe fluxo de convite de membros na UI — a proteção está no banco e o uso/limite aparece em Assinatura e Equipe IA.
- [x] Testes: 129/129 unitários, typecheck e build limpos; SQL de regressão `src/test/company-quotas.sql` (rollback) e cenários de isolamento/cota compartilhada executados em Postgres local descartável (instalação limpa 0000→0010 e upgrade com dados pré-existentes).
- [ ] Aplicação da migração 0010 no Supabase hospedado: não verificável a partir deste ambiente; publicação do código é separada da migração do banco. Confirmar no painel/Supabase antes de declarar cotas ativas em produção.
- [ ] Pagamentos Kiwify validados com entrega real continuam pendentes — código preparado no Bloco 2; faltam segredos, cadastro do webhook e teste real (ver docs/kiwify-webhook.md).
- [x] Owner decisions applied: START basic AI (ATHENA, 100/mês, server-side), "Em breve" on unimplemented GROWTH/PRO items, canceled keeps access until paid period end, stale AI reservations expire after 2 min, reset form only via recovery link. 97 local tests passed in the previously recorded run; new WhatsApp tests have not yet been run in this environment.
- [x] Kiwify date/payload formats (ISO com/sem fuso, só-data e formatos brasileiros em America/Sao_Paulo) e fluxo de cancelamento/reembolso/atraso implementados e testados no Bloco 2; formato real ainda precisa ser confirmado com entrega de teste da Kiwify.
- [ ] Verify PWA installation/offline on served production assets (blocked: preview offline navigation was blank; no publication authorized). Do not advertise offline functionality.
- [ ] Honest integration availability: Sheets/Gmail/Excel/Instagram need credentials and approvals; GitHub Actions pending outside environment.
- [x] Kiwify receiving/checkout finalized in code (Bloco 2): single public endpoint, HMAC-SHA1 signature, lifecycle and safe pre-signup association (pending record + redelivery, no ghost access). Official payload/auth contract still needs a real Kiwify test delivery.
- [ ] Verify real database quota concurrency and billing transitions on the hosted database (company-quota logic verified locally in disposable Postgres; hosted verification still pending).
- [ ] Verify diagnostic reuse, auth and public navigation; authenticated checks require an authorized account.
- [ ] Validate recurring products, official payment deliveries, Gemini and production release (blocked until external configuration and critical checks).
- [ ] Rebuild focused executive diagnostic report and verify diagnostic rules, CTAs and desktop/mobile rendering without external calls.
- [ ] Replace provisional recreated ADVEXON logo with exact approved artwork (blocked: original asset not supplied).
- [ ] Localize authentication errors and accessible validation to PT-BR; verify focused tests and browser flow.
- [ ] Verify signed-in internal plan switching end-to-end (blocked: owner account not yet identified).
- [ ] Link owner's internal account (blocked until owner creates/signs into her account).
- [ ] Live ATHENA reply via Gemini (blocked: earlier 503 "high demand"; retry later).
- [ ] Per-client connections (Google Drive, Excel, Outlook): workspace OAuth clients must be created first.

## Bloco 2 — pagamentos Kiwify (código preparado, sem credenciais reais)
- [x] Endpoint único `POST /api/public/webhooks/kiwify`; rota duplicada `/api/webhooks/kiwify` neutralizada (404, não processa). Sem `KIWIFY_WEBHOOK_TOKEN`/`KIWIFY_PRODUCT_PLAN_MAP` completos o recebimento recusa com 503 e nada ativa; erros sem dados pessoais/segredos.
- [x] Assinatura HMAC-SHA1 em tempo constante, corpo ≤64 KiB, content-type/JSON validados, produto desconhecido rejeitado (422), plano só pelo `Product.product_id` mapeado no servidor; clique no checkout nunca libera acesso.
- [x] Parser de datas ISO com/sem fuso, só-data e formatos brasileiros (America/Sao_Paulo); compra paga sem vigência utilizável vira pendência registrada (`missing_period`), nunca acesso sem prazo.
- [x] Migração 0011: lifecycle por empresa própria do comprador (ativa/atraso/cancelada até fim do período pago/reembolso e chargeback revogam inclusive após cancelamento), idempotência pedido+status, evento antigo não sobrescreve estado novo, reativação com período posterior volta a ativar, Pix/boleto/recusada não rebaixam vigente. Comprador sem conta confirmada (ou e-mail ambíguo): pendência registrada + 503 para reentrega, sem conta fantasma.
- [x] UI Minha assinatura/Planos sem mudança de estilo: estados claros (sem assinatura, pendente, ativa, atraso, cancelada até data, reembolsada), aviso honesto quando o recebimento ainda não está configurado (boolean do servidor, sem expor segredo) e orientação de usar o mesmo e-mail da conta no checkout.
- [x] Testes: suíte unitária completa, typecheck e build limpos; migrações 0000→0011 e cenários de lifecycle executados em Postgres local descartável; regressão SQL com rollback em `src/test/kiwify-idempotency.sql`.
- [ ] Falta da Elza/Kiwify (código publicado ≠ webhook validado): aplicar migrações 0010/0011 no Supabase hospedado, inserir os dois secrets no ambiente, cadastrar a URL pública na Kiwify e validar entrega de teste + eventos reais. Detalhe em `docs/kiwify-webhook.md`.

## Bloco 3 — simulador de atendimento Athena (código)
- [x] Simulador utilizável pelo membro logado em `/app/atendimento`: mensagem simulada entra pela mesma ingestão do webhook oficial (contato/conversa/mensagem persistidos na empresa do membro, idempotência por `external_id`), aparece na caixa de entrada, abre a conversa e permite assumir/devolver a Athena por conversa; resposta da equipe pausa a IA. Fica explícito que é simulação, sem WhatsApp real.
- [x] Base da empresa em `/app/atendimento/configurar` (migração 0012: `business_address` e `knowledge_base` em `wa_channels`, sem conteúdo semeado): prompt, horário, endereço, base de conhecimento e mensagem de handoff. RLS existente preservada — membros leem/testam, somente o owner edita (UI somente-leitura para membro comum); nenhuma empresa lê a base de outra. Código tolera a migração ainda não aplicada (leitura `select('*')`, salvamento parcial avisado).
- [x] Resposta da Athena: regras locais sem custo de cota (horário/endereço somente se cadastrados; handoff pausa a conversa), silêncio honesto com IA desligada, conversa assumida ou sem plano Athena ativo (START/GROWTH/PRO; sem assinatura não há resposta automática). Correção: o simulador antes exigia GROWTH/PRO e chamava o Gemini sem `agent_id`; agora usa a matriz da Athena e `agent_id='athena'` na reserva atômica por empresa (cota 100/1.000/5.000, idempotência pela mensagem recebida).
- [x] Gemini pronto via `GEMINI_API_KEY` no servidor: sem chave, fallback honesto (mensagem registrada, aviso de IA não configurada, nenhuma reserva de cota nem resposta fingida; estado mostrado na tela como boolean, sem expor segredo). Com chave, contexto usa só prompt/horário/endereço/base da própria empresa e últimas mensagens da conversa.
- [x] Testes: regras locais, validação PT-BR, persistência/idempotência, handoff, IA desligada/assumida/devolvida, sem plano, fallback sem chave, mock com chave (agent/cota/base própria), cota esgotada e isolamento entre empresas; suíte completa, typecheck e build limpos.
- [ ] Depende da Elza/externo: aplicar migrações 0010/0011/0012 no Supabase hospedado (não verificável daqui), inserir `GEMINI_API_KEY` no ambiente do servidor e validar uma resposta real da Athena; WhatsApp oficial continua dependendo de configuração/aprovação da Meta (webhook/Embedded Signup/Graph API são blocos seguintes).
