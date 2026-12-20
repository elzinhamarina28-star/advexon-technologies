# Gemini / Athena — integração preparada e validação pendente

Estado em 20/12/2026 (Bloco 4): **código pronto e publicado ≠ Gemini real
validado**. Nenhuma chamada real foi feita neste bloco (testes usam fetch
simulado) e nenhum segredo está neste documento. A IA só passa a responder de
verdade depois de inserir a chave no ambiente publicado e validar uma chamada
controlada, como descrito abaixo.

## Variáveis de ambiente (somente servidor)

Guardar segredos somente no gerenciador de secrets do ambiente de execução,
nunca no código, no cliente ou em chat:

- `GEMINI_API_KEY` (obrigatória): chave da conta Gemini da proprietária.
  Sem ela, Athena/Ethan/Follow-up e o simulador respondem honestamente que a
  IA ainda não está configurada, **sem reservar nem consumir cota** e sem
  fingir resposta. As regras locais gratuitas do simulador (horário, endereço
  e encaminhamento para humano, com dados cadastrados) continuam funcionando.
- `GEMINI_MODEL` (opcional): nome do modelo a usar. Se ausente, vale o padrão
  atual do código (`gemini-3.7-flash`). Só alterar depois de confirmar, na
  conta da proprietária, quais modelos estão disponíveis para a chave; nome
  inválido ou modelo indisponível gera aviso claro, sem chamada indevida.

O estado de configuração aparece na interface apenas como boolean
(Configurações → IA (Gemini) e no simulador de atendimento); a chave nunca é
exposta ao navegador.

## Comportamento implementado

- Reserva atômica de cota por empresa antes da chamada (`agent_id`
  athena/ethan/follow-up, matriz START/GROWTH/PRO, cotas 100/1.000/5.000).
  Cota esgotada ou agente fora do plano: o Gemini nem é chamado.
- Idempotência por solicitação/mensagem: repetição devolve a resposta gravada
  sem nova chamada nem novo consumo; o fingerprint inclui agente, prompt da
  empresa e histórico, então um ID nunca reproduz resposta de outro agente ou
  de outra empresa.
- Falha do provedor grava a reserva como `failed` (libera a cota); reserva
  presa em `pending` expira no banco após 2 minutos.
- Cliente com timeout de 25s, limites de entrada/saída e um único retry
  apenas para respostas transitórias do provedor (429/5xx, respeitando
  `Retry-After` com teto). Timeout/rede não têm retry automático (o provedor
  pode ter gerado), e o retry interno nunca duplica a reserva de cota.
- Erros classificados em PT-BR: IA não configurada, chave inválida, sem
  acesso, modelo indisponível, limite temporário do provedor, indisponível,
  timeout, resposta bloqueada/vazia e mensagem não processável.
- Logs registram apenas status/classe do erro — nunca chave, prompt,
  mensagens ou payload do provedor.
- Contexto do atendente: somente prompt/horário/endereço/base da própria
  empresa + histórico limitado da conversa, com instruções anti-invenção,
  encaminhamento para humano quando falta informação e recusa a revelar
  instruções internas.

## Validação pendente (depende da proprietária)

1. Aplicar as migrações 0010/0011/0012 no Supabase hospedado (não verificável
   a partir do ambiente de desenvolvimento).
2. Inserir `GEMINI_API_KEY` nos secrets do ambiente publicado (navegador/cofre
   seguro; nunca em chat ou no repositório).
3. Confirmar na conta Gemini se o modelo padrão está disponível para a chave;
   se não estiver, definir `GEMINI_MODEL` com um modelo confirmado da conta.
4. Fazer **uma** chamada real controlada (por exemplo, uma mensagem no
   simulador de atendimento com uma empresa START ativa) e observar: resposta
   recebida, consumo de 1 interação na cota da empresa e custo/uso no painel
   da conta Gemini.
5. Só depois dessa validação declarar a IA real funcionando; até lá, a
   interface não promete disponibilidade real.
