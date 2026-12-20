## Fase 1 — conta, dados reais, planos e documentos
- [ ] Confirmar cadastro, login, logout e recuperação com o provedor ativo; fluxo real de e-mail depende de conta e caixa de entrada autorizadas. (Fluxos habilitados no código; falta o teste real de e-mail com conta autorizada.)
- [x] Painel autenticado com conversas, oportunidades, follow-ups e tarefas reais; demonstrações continuam somente nas páginas públicas.
- [x] Catálogo de limites START/GROWTH/PRO no banco, plano inicial sem assinatura ativa e contador mensal de interações (exibido na página de assinatura).
- [x] Termos de Uso, Política de Privacidade e Política de Cancelamento com links no rodapé, sem alterar o tema.
- [x] Testes, compilação e verificação das páginas públicas; sem publicação.

## Próximas fases do plano aprovado
1. Cotas por empresa (concluídas no código, migração 0010 — ver Bloco 1 abaixo) e pagamentos Kiwify validados (pendente).
2. Caixa de entrada e simulador de WhatsApp.
3. Atendente Gemini com cotas e idempotência.
4. Webhook oficial preparado e desligado até configuração.
5. Embedded Signup/WhatsApp Cloud API, condicionados à configuração e aprovação da Meta.
6. Piloto, acompanhamento de custos e extras opcionais.

- [ ] Multiempresa + atendente WhatsApp (plano aprovado 24/10): migração 0007 (empresas/membros/inbox), caixa de entrada e simulador já existem em main. Cotas por empresa implementadas no Bloco 1 (migração 0010). A resposta IA pelo webhook oficial, Embedded Signup e envio Graph API permanecem por implementar e dependem também da configuração/aprovação Meta.

## Bloco 1 — cotas por empresa (código)
- [x] Migração 0010: `subscriptions.company_id` e `ai_requests.company_id/agent_id` com backfill (assinatura pessoal → empresa própria do comprador; uso/registros → empresa ativa), FKs, índices, RLS por empresa em oportunidades/tarefas/assinatura e locks de concorrência por empresa.
- [x] Enforcement por empresa no banco/servidor: interações IA/mês (idempotência e expiração de reservas preservadas), contatos/oportunidades (NULL = sem limite numérico publicado, nunca zero para plano ativo; sem assinatura sem acesso pago), usuários/membros (trigger bloqueia acima do limite, inclusive via service role) e agentes existentes ATHENA/ETHAN/FOLLOW-UP (matriz de planos + `agent_limit`). Membro convidado opera na empresa pagante e compartilha a mesma cota; outra empresa não lê nem consome cota alheia.
- [x] UI sem mudança de estilo: assinatura mostra uso/limites da empresa (interações, contatos, usuários, agentes) com avisos de limite; Vendas/Organização/Dashboard/Equipe IA por empresa; conta "Sem assinatura" preservada. Não existe fluxo de convite de membros na UI — a proteção está no banco e o uso/limite aparece em Assinatura e Equipe IA.
- [x] Testes: 129/129 unitários, typecheck e build limpos; SQL de regressão `src/test/company-quotas.sql` (rollback) e cenários de isolamento/cota compartilhada executados em Postgres local descartável (instalação limpa 0000→0010 e upgrade com dados pré-existentes).
- [ ] Aplicação da migração 0010 no Supabase hospedado: não verificável a partir deste ambiente; publicação do código é separada da migração do banco. Confirmar no painel/Supabase antes de declarar cotas ativas em produção.
- [ ] Pagamentos Kiwify validados (payload real, token, IDs de produto) continuam pendentes — fora do Bloco 1.
- [x] Owner decisions applied: START basic AI (ATHENA, 100/mês, server-side), "Em breve" on unimplemented GROWTH/PRO items, canceled keeps access until paid period end, stale AI reservations expire after 2 min, reset form only via recovery link. 97 local tests passed in the previously recorded run; new WhatsApp tests have not yet been run in this environment.
- [ ] Kiwify date/payload format and cancellation flow (blocked: no real payload, token or product IDs).
- [ ] Verify PWA installation/offline on served production assets (blocked: preview offline navigation was blank; no publication authorized). Do not advertise offline functionality.
- [ ] Honest integration availability: Sheets/Gmail/Excel/Instagram need credentials and approvals; GitHub Actions pending outside environment.
- [ ] Finalize existing Kiwify receiving and checkout links; verify official payload/auth contract, subscription lifecycle and safe pre-signup association.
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
