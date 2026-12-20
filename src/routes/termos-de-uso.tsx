import { createFileRoute, Link } from '@tanstack/react-router';
import { LegalPage, LegalSection } from '@/features/legal/LegalPage';

const title = 'Termos de Uso | ADVEXON';
const description = 'Condições para acessar e usar a plataforma ADVEXON Technologies.';

export const Route = createFileRoute('/termos-de-uso')({
  head: () => ({ meta: [{ title }, { name: 'description', content: description }, { property: 'og:title', content: title }, { property: 'og:description', content: description }, { property: 'og:type', content: 'website' }, { name: 'twitter:card', content: 'summary' }] }),
  component: Page,
});

function Page() {
  return <LegalPage title="Termos de Uso" description={description}>
    <LegalSection title="1. Sobre estes termos"><p>Estes termos orientam o uso da ADVEXON Technologies, incluindo o site, o diagnóstico, a área do cliente e os recursos que forem disponibilizados em cada plano. Ao criar uma conta ou usar a plataforma, você concorda com estas condições e com a <Link to="/politica-de-privacidade">Política de Privacidade</Link>.</p></LegalSection>
    <LegalSection title="2. Conta e segurança"><p>Você deve informar dados corretos, manter sua senha em sigilo e usar somente contas e integrações que esteja autorizado a acessar. A confirmação de e-mail pode ser exigida antes do primeiro acesso. Avise o suporte se suspeitar de uso indevido da sua conta.</p></LegalSection>
    <LegalSection title="3. Planos, limites e ativação"><p>Os planos START, GROWTH e PRO possuem preços, recursos e limites apresentados na página de planos. A seleção de um plano ou a abertura de um checkout não ativa, por si só, o acesso pago. A ativação depende da confirmação do pagamento e das regras da assinatura.</p><p>Recursos marcados como demonstração, simulador, em preparação ou em breve não devem ser interpretados como serviços já conectados ou resultados reais da sua empresa.</p></LegalSection>
    <LegalSection title="4. Uso da inteligência artificial"><p>As respostas de IA apoiam a operação, mas podem conter erros ou omissões. Revise informações e decisões importantes antes de agir. A plataforma não substitui aconselhamento jurídico, financeiro, médico ou outro serviço profissional.</p></LegalSection>
    <LegalSection title="5. Uso permitido"><ul><li>Não utilize a plataforma para fraude, spam, violação de privacidade ou qualquer atividade ilegal.</li><li>Não tente contornar limites, regras de acesso, autenticação ou proteções do serviço.</li><li>Não envie conteúdo sem ter os direitos e autorizações necessários.</li><li>Ao usar integrações, respeite também as regras do respectivo provedor.</li></ul></LegalSection>
    <LegalSection title="6. Disponibilidade e evolução"><p>A plataforma pode receber melhorias, correções e ajustes de segurança. Integrações externas podem ficar indisponíveis por decisão ou instabilidade do provedor. Funcionalidades futuras somente serão consideradas disponíveis quando essa indicação for removida no produto.</p></LegalSection>
    <LegalSection title="7. Cancelamento"><p>O cancelamento interrompe novas renovações e segue a <Link to="/politica-de-cancelamento">Política de Cancelamento</Link>. O acesso já pago permanece até o fim do período vigente, salvo reembolso confirmado ou outra obrigação legal.</p></LegalSection>
    <LegalSection title="8. Suporte"><p>Dúvidas sobre estes termos podem ser enviadas para <a href="mailto:suporteadvexon@gmail.com">suporteadvexon@gmail.com</a>.</p></LegalSection>
  </LegalPage>;
}
