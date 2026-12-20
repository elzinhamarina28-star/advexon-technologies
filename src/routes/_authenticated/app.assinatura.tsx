import { createFileRoute, Link } from '@tanstack/react-router';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { plans, formatPrice } from '@/features/pricing/config';
import { pageHead, useAccountPlanUsage, useSubscription } from '@/features/client-app/data';
import { useQuery } from '@tanstack/react-query';
import { hasPaidAccess, interactionPercent, isAtLimit, statusLabel, subscriptionStateMessage } from '@/features/client-app/entitlements';
import { getBillingIntegrationStatus } from '@/features/billing/billing.functions';
import { InternalTestPanel } from '@/features/client-app/InternalTestPanel';

export const Route = createFileRoute('/_authenticated/app/assinatura')({ head: pageHead('Minha assinatura'), component: Page });

const number = (value: number) => value.toLocaleString('pt-BR');

function Usage() {
  const usage = useAccountPlanUsage();
  if (usage.isLoading) return <p role="status"><Loader2 className="cd-spin" />Carregando uso do plano…</p>;
  if (usage.isError || !usage.data) return <div role="alert"><p>Erro ao carregar o uso do plano.</p><Button variant="ghost" onClick={() => usage.refetch()}>Tentar novamente</Button></div>;
  const u = usage.data;
  const percent = interactionPercent(u.used_interactions, u.interaction_limit);
  const month = new Date(`${u.period_start}T00:00:00Z`).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const usageOf = (used: number | null, limit: number | null) =>
    used === null ? (limit === null ? '—' : number(limit)) : limit === null ? number(used) : `${number(used)} de ${number(limit)}`;
  const metrics = [
    { label: 'Contatos da empresa', value: usageOf(u.used_contacts, u.contact_limit), note: u.contact_limit === null ? 'Sem limite numérico publicado' : undefined },
    { label: 'Usuários da empresa', value: usageOf(u.used_users, u.user_limit), note: undefined },
    { label: 'Agentes IA incluídos', value: usageOf(u.used_agents, u.agent_limit), note: u.agent_limit === null ? 'Sem limite numérico publicado' : undefined },
  ];
  const warnings = [
    isAtLimit(u.used_interactions, u.interaction_limit) && 'Limite mensal de interações IA da empresa atingido.',
    isAtLimit(u.used_contacts, u.contact_limit) && 'Limite de contatos da empresa atingido.',
    isAtLimit(u.used_users, u.user_limit) && 'Limite de usuários da empresa atingido.',
    u.used_agents !== null && u.agent_limit !== null && u.used_agents > u.agent_limit && 'Agentes incluídos acima do limite do plano atual.',
  ].filter(Boolean) as string[];
  return <>
    <h2 className="app-gap">Uso do plano{u.plan_name ? ` ${u.plan_name}` : ''}{u.company_name ? ` · ${u.company_name}` : ''}</h2>
    <p className="cd-small">Uso compartilhado por toda a empresa. Interações IA em {month}</p>
    <div className="cd-metrics app-gap">
      <div><strong>{number(u.used_interactions)}{u.interaction_limit !== null && ` de ${number(u.interaction_limit)}`}</strong><span>Interações utilizadas</span></div>
      <div><strong>{u.remaining_interactions !== null ? number(u.remaining_interactions) : '—'}</strong><span>Interações restantes</span></div>
      {metrics.map(metric => <div key={metric.label}><strong>{metric.value}</strong><span>{metric.label}{metric.note ? ` · ${metric.note}` : ''}</span></div>)}
    </div>
    {u.interaction_limit !== null && <div className="cd-bar app-gap" role="progressbar" aria-label="Uso de interações IA do mês" aria-valuemin={0} aria-valuemax={u.interaction_limit} aria-valuenow={Math.min(u.used_interactions, u.interaction_limit)}><i style={{ width: `${percent}%` }} /></div>}
    {warnings.map(warning => <p key={warning} className="cd-small app-gap" role="alert">{warning}</p>)}
    {!hasPaidAccess(u) && <p className="cd-small app-gap">Sem assinatura ativa: os recursos pagos seguem bloqueados até a confirmação do pagamento.</p>}
    <p className="cd-small app-gap">O contador renova no início de cada mês. Somente interações concluídas ou em andamento contam.</p>
  </>;
}

function Page() {
  const sub = useSubscription();
  const billing = useQuery({ queryKey: ['billing-integration'], queryFn: () => getBillingIntegrationStatus() });
  const plan = plans.find(p => p.id === sub.data?.plan_id);
  const active = hasPaidAccess(sub.data);
  const periodLabel = sub.data?.status === 'canceled' ? 'acesso até' : sub.data?.status === 'active' ? 'renova em' : 'período até';
  return <>
    <h1 className="section-title">Minha assinatura</h1>
    {sub.data?.internal_test && <InternalTestPanel subscription={sub.data} />}
    <article className="cd-card app-gap">
      {sub.isLoading ? <div className="cd-center"><Loader2 className="cd-spin" />Carregando…</div> : sub.isError ? <p role="alert">Erro ao carregar assinatura.</p> : <>
        <h2>Plano: {plan?.name ?? 'Nenhum'} <em className="cd-tag">{statusLabel[sub.data?.status ?? 'inactive']}</em></h2>
        {plan ? <><p>{sub.data?.internal_test ? 'Assinatura interna de teste · sem cobrança' : `R$ ${formatPrice(plan.price)}/${plan.billingPeriod}`}{sub.data?.current_period_end && ` · ${periodLabel} ${new Date(sub.data.current_period_end).toLocaleDateString('pt-BR')}`}</p>
          <ul className="cd-list app-gap">{plan.features.map(f => <li key={f}>{f}</li>)}</ul></>
          : <p className="cd-small">Você usa os recursos gratuitos: diagnóstico e ADVEXON Score.</p>}
        <p className="cd-small app-gap" role="status">{subscriptionStateMessage(sub.data)}</p>
        <Usage />
        {!active && billing.data && !billing.data.receivingConfigured && <p className="cd-small app-gap">A ativação automática após o pagamento ainda está em configuração final. Se você já pagou e o plano não ativou, fale com o suporte abaixo.</p>}
        {!active && <p className="cd-small app-gap">Ao assinar, use no checkout o mesmo e-mail desta conta para o plano ativar automaticamente após a confirmação do pagamento.</p>}
        <Button asChild variant="nexa" className="app-gap"><Link to="/planos">Ver planos</Link></Button>
        <p className="cd-small app-gap">Suporte: <a className="nav-link" href="mailto:suporteadvexon@gmail.com">suporteadvexon@gmail.com</a></p>
      </>}
    </article>
  </>;
}
