import { createFileRoute } from '@tanstack/react-router';
import { LegalPage, LegalSection } from '@/features/legal/LegalPage';

const title = 'Política de Cancelamento | ADVEXON';
const description = 'Como solicitar o cancelamento e o que acontece com o acesso já contratado.';

export const Route = createFileRoute('/politica-de-cancelamento')({
  head: () => ({ meta: [{ title }, { name: 'description', content: description }, { property: 'og:title', content: title }, { property: 'og:description', content: description }, { property: 'og:type', content: 'website' }, { name: 'twitter:card', content: 'summary' }] }),
  component: Page,
});

function Page() {
  return <LegalPage title="Política de Cancelamento" description={description}>
    <LegalSection title="1. Como solicitar"><p>Envie um pedido para <a href="mailto:suporteadvexon@gmail.com">suporteadvexon@gmail.com</a> usando o e-mail da conta. Informe apenas o necessário para localizar a assinatura. Não envie senha, dados completos de cartão ou códigos de verificação.</p></LegalSection>
    <LegalSection title="2. Efeito do cancelamento"><p>O cancelamento impede novas renovações da assinatura. Depois da confirmação, você mantém o acesso aos recursos do plano até o fim do período que já foi pago. Não é criada uma nova cobrança pela simples solicitação de cancelamento.</p></LegalSection>
    <LegalSection title="3. Pagamentos pendentes ou em atraso"><p>Uma cobrança pendente ou em atraso não gera um novo período de acesso pago. Quando existir um período já confirmado e ainda vigente, ele continuará respeitado até a data de término correspondente.</p></LegalSection>
    <LegalSection title="4. Reembolsos"><p>Quando um reembolso for confirmado, o acesso associado poderá ser encerrado. Não presuma estorno proporcional automático: cada situação depende da confirmação do provedor de pagamento e das regras aplicáveis. Nada nesta política elimina direitos obrigatórios previstos na legislação.</p></LegalSection>
    <LegalSection title="5. Demonstrações e simuladores"><p>Recursos gratuitos, demonstrações e simuladores não geram assinatura paga e não precisam de cancelamento. Interromper o uso dessas páginas não altera uma assinatura que já exista.</p></LegalSection>
    <LegalSection title="6. Confirmação e dúvidas"><p>O suporte responderá ao pedido pelo e-mail informado. Se você não receber retorno ou precisar revisar a solicitação, escreva para <a href="mailto:suporteadvexon@gmail.com">suporteadvexon@gmail.com</a>.</p></LegalSection>
  </LegalPage>;
}
