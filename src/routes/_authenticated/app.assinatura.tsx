import { createFileRoute, Link } from '@tanstack/react-router';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { plans, formatPrice } from '@/features/pricing/config';
import { pageHead, useAccountPlanUsage, useSubscription } from '@/features/client-app/data';
import { hasPaidAccess, interactionPercent, statusLabel } from '@/features/client-app/entitlements';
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
  const limits = [
    u.contact_limit !== null && { label: 'Contatos', value: number(u.contact_limit) },
    u.user_limit !== null && { label: 'Usuários', value: number(u.user_limit) },
    u.agent_limit !== null && { label: 'Agentes IA', value: number(u.agent_limit) },
  ].filter(Boolean) as { label: string; value: string }[];
  return <>
    <h2 className="app-gap">Uso do plano{u.plan_name ? ` ${u.plan_name}` : ''}</h2>
    <p className="cd-small">Interações IA em {month}</p>
    <div className="cd-metrics app-gap">
      <div><strong>{number(u.used_interactions)}{u.interaction_limit !== null && ` de ${number(u.interaction_limit)}`}</strong><span>Interações utilizadas</span></div>
      <div><strong>{u.remaining_interactions !== null ? number(u.remaining_interactions) : '—'}</strong><span>Interações restantes</span></div>
      {limits.map(limit => <div key={limit.label}><strong>{limit.value}</strong><span>Limite de {limit.label.toLowerCase()}</span></div>)}
    </div>
    {u.interaction_limit !== null && <div className="cd-bar app-gap" role="progressbar" aria-label="Uso de interações IA do mês" aria-valuemin={0} aria-valuemax={u.interaction_limit} aria-valuenow={Math.min(u.used_interactions, u.interaction_limit)}><i style={{ width: `${percent}%` }} /></div>}
    <p className="cd-small app-gap">O contador renova no início de cada mês. Somente interações concluídas ou em andamento contam.</p>
  </>;
}

function Page() {
  const sub = useSubscription();
  const plan = plans.find(p => p.id === sub.data?.plan_id);
  const active = hasPaidAccess(sub.data);
  return <>
    <h1 className="section-title">Minha assinatura</h1>
    {sub.data?.internal_test && <InternalTestPanel subscription={sub.data} />}
    <article className="cd-card app-gap">
      {sub.isLoading ? <div className="cd-center"><Loader2 className="cd-spin" />Carregando…</div> : sub.isError ? <p role="alert">Erro ao carregar assinatura.</p> : <>
        <h2>Plano: {plan?.name ?? 'Nenhum'} <em className="cd-tag">{statusLabel[sub.data?.status ?? 'inactive']}</em></h2>
        {plan ? <><p>{sub.data?.internal_test ? 'Assinatura interna de teste · sem cobrança' : `R$ ${formatPrice(plan.price)}/${plan.billingPeriod}`}{sub.data?.current_period_end && ` · renova em ${new Date(sub.data.current_period_end).toLocaleDateString('pt-BR')}`}</p>
          <ul className="cd-list app-gap">{plan.features.map(f => <li key={f}>{f}</li>)}</ul></>
          : <p className="cd-small">Você usa os recursos gratuitos: diagnóstico e ADVEXON Score.</p>}
        <Usage />
        {!active && <p className="cd-small app-gap">A contratação online ainda não está disponível. Quando estiver, o plano é ativado automaticamente só após a confirmação do pagamento.</p>}
        <Button asChild variant="nexa" className="app-gap"><Link to="/planos">Ver planos</Link></Button>
        <p className="cd-small app-gap">Suporte: <a className="nav-link" href="mailto:suporteadvexon@gmail.com">suporteadvexon@gmail.com</a></p>
      </>}
    </article>
  </>;
}
