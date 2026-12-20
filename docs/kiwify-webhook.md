# Recebimento Kiwify — implementação e pendências

Estado em 20/12/2026 (Bloco 2): **código preparado e publicado ≠ webhook
cadastrado/validado**. O recebimento só passa a funcionar depois de inserir os
segredos no ambiente, cadastrar a URL na Kiwify e validar uma entrega real de
teste. Nenhuma compra real foi feita nesta validação e nenhum segredo está
neste documento.

## Produtos recorrentes da ADVEXON

Cada plano tem seu próprio produto recorrente na Kiwify:

- START — produto `a2a02780-ce26-11f1-9bfa-85be018fca64`, checkout `https://pay.kiwify.com.br/mvbyFpb`
- PRO — produto `efe1fc80-ce26-11f1-9bfa-85be018fca64`, checkout `https://pay.kiwify.com.br/9dDlNkl`
- GROWTH — produto `d8926d30-ce26-11f1-a270-0f56b2a713a8`, checkout `https://pay.kiwify.com.br/vOEnp57`

Os IDs foram obtidos da URL de edição dos produtos; os links de checkout foram
fornecidos pela proprietária. Não confundir IDs de produto com códigos curtos
de checkout. Preços publicados: START R$ 9,99, GROWTH R$ 89,99 e
PRO R$ 229,99/mês.

## Variáveis de ambiente (somente servidor)

Guardar segredos somente no gerenciador de secrets do ambiente de execução,
nunca no código, no cliente ou em chat:

- `KIWIFY_WEBHOOK_TOKEN`: token gerado na Kiwify para o webhook (segredo do
  HMAC). Sem ele, o endpoint responde 503 e nada é processado.
- `KIWIFY_PRODUCT_PLAN_MAP`: JSON que associa cada ID de produto ao plano
  interno. Sem ele (ou incompleto/inválido), o endpoint responde 503 e nada
  é processado.

Formato do `KIWIFY_PRODUCT_PLAN_MAP` (os três planos são obrigatórios;
produto desconhecido no evento é rejeitado com 422):

```json
{
  "products": {
    "a2a02780-ce26-11f1-9bfa-85be018fca64": "start",
    "efe1fc80-ce26-11f1-9bfa-85be018fca64": "pro",
    "d8926d30-ce26-11f1-a270-0f56b2a713a8": "growth"
  }
}
```

O plano é selecionado exclusivamente pelo `Product.product_id` do webhook.
O servidor não confia em nomes, preços, links de checkout nem num `plan_id`
enviado pelo comprador. Clicar no checkout nunca libera acesso.

## Endpoint e eventos

- Endpoint único: `POST /api/public/webhooks/kiwify`.
- A rota antiga `POST /api/webhooks/kiwify` foi neutralizada (responde 404 e
  não processa nada) para não existirem duas superfícies de recebimento.
- Configurar um webhook por produto caso a interface da Kiwify exija
  selecionar apenas um produto por webhook.
- Selecionar: compra aprovada, assinatura renovada, assinatura atrasada,
  assinatura cancelada, reembolso e chargeback. Pix/boleto gerados e compra
  recusada são opcionais e nunca concedem acesso (marcam "pagamento
  pendente" para quem ainda não tem assinatura vigente).

## Autenticação e validações

- Assinatura `?signature=` verificada com HMAC-SHA1 usando o token como
  segredo (JSON reserializado e bytes originais), comparação em tempo
  constante, antes de qualquer escrita. Token no corpo não substitui a
  assinatura.
- Content-Type precisa ser JSON (415 caso contrário); corpo limitado a
  64 KiB reais (413); JSON inválido ou evento fora do formato: 400.
- Erros nunca retornam dados pessoais nem segredos.
- Compra aprovada/renovação só ativa com `order_status=paid`, período de
  acesso futuro e sem `customer_access.has_access=false`.
  `waiting_payment`/`refused` viram pendência registrada; `refunded`/
  `chargedback` revogam; status desconhecido é rejeitado (422).
- Datas de vigência aceitas (`customer_access.access_until`, depois
  `next_payment`, depois `next_payment_date`; vale a primeira que parsear):
  ISO com fuso (`2027-01-01T12:00:00Z`, `-03:00`, `-0300`), ISO sem fuso
  (`2027-01-01T12:00:00` ou com espaço), só data ISO (`2027-01-01`) e
  formatos brasileiros (`01/01/2027`, `01/01/2027 12:00`, `01-01-2027`).
  Valores sem fuso são lidos em America/Sao_Paulo (UTC-3 fixo); só-data
  significa fim daquele dia em São Paulo. Data inválida/impossível nunca
  inventa período.
- Primeira compra paga sem próxima cobrança utilizável (ausente/inválida/
  passada): evento registrado como pendência `missing_period` em
  `billing_events`, assinatura fica "pendente" e **nenhum acesso sem prazo é
  liberado**. Revisão manual/reprocessamento a partir da pendência
  registrada; uma entrega posterior com vigência válida ativa normalmente.
- Idempotência por pedido+status na RPC `process_kiwify_webhook`
  (migração 0011), restrita a `service_role`: reentrega não ativa duas
  vezes, evento antigo não sobrescreve estado mais novo, reembolso do pedido
  bloqueia replay da aprovação e renovação/reativação com período posterior
  volta a ativar mesmo após cancelamento da mesma assinatura.

## Associação à conta e ciclo de vida

- A compra associa pelo e-mail do comprador a **exatamente uma** conta
  existente com e-mail confirmado; a assinatura pertence à empresa própria
  desse comprador. Por isso o checkout deve usar o mesmo e-mail da conta
  ADVEXON (avisado em Planos e em Minha assinatura).
- Comprador ainda sem conta (ou e-mail duplicado/ambíguo): o evento é
  registrado como pendência de associação em `billing_events` (sem
  `user_id`/`processed_at`, com o e-mail guardado só nessa tabela
  service-role), nada é ativado, nenhuma conta fantasma é criada e o
  endpoint responde 503 para a Kiwify reentregar — ao criar/confirmar a
  conta com o mesmo e-mail, a reentrega associa e processa o mesmo evento.
  Se as reentregas acabarem antes do cadastro, a pendência continua
  registrada para reprocessamento manual.
- Ativa: acesso até `current_period_end`. Atraso (`past_due`): recursos
  pagos bloqueados até regularizar. Cancelada: acesso mantido até o fim do
  período já pago, sem renovação. Reembolso/chargeback do pedido vigente:
  revoga na hora, inclusive após cancelamento. Pix/boleto/recusada não
  rebaixam assinatura vigente.
- A página Minha assinatura mostra esses estados em linguagem simples e,
  quando o recebimento ainda não está configurado no ambiente (detectado no
  servidor, sem expor segredo), avisa que a ativação automática está em
  configuração final.

## O que falta (Elza/Kiwify) para validar de verdade

1. Aplicar as migrações pendentes no Supabase hospedado (0010 e 0011) e
   confirmar no painel — publicação do código não aplica migração.
2. Gerar o token do webhook na Kiwify e inserir `KIWIFY_WEBHOOK_TOKEN` e
   `KIWIFY_PRODUCT_PLAN_MAP` como secrets do ambiente publicado (pelo cofre/
   painel, nunca em chat).
3. Cadastrar na Kiwify a URL `https://advexon.tech/api/public/webhooks/kiwify`
   (um webhook por produto, se a interface exigir) com os eventos acima.
4. Fazer uma entrega de teste da Kiwify e validar compra aprovada, renovação,
   atraso, cancelamento, reembolso e chargeback com conta de teste usando o
   mesmo e-mail no checkout.
5. Confirmar no banco/painel que concede e revoga acesso corretamente antes
   de anunciar a venda recorrente como ativa.

## Fontes

- Kiwify — Como funcionam os webhooks: https://ajuda.kiwify.com.br/pt-br/article/como-funcionam-os-webhooks-2ydtgl/
- Kiwify — documentação dos payloads: https://kiwify.notion.site/Webhooks-pt-br-c77eb84be10c42e6bb97cd391bca9dce
- Kiwify — Onde encontro a ID do produto?: https://ajuda.kiwify.com.br/pt-br/article/onde-encontro-a-id-do-produto-1li295v/
