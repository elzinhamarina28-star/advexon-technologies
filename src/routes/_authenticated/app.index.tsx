import { createFileRoute, Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Gauge, Loader2 } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { categories } from '@/features/diagnostic/score';
import { agents } from '@/features/agents/definitions';
import { OperationFlow, Status } from '@/features/shared/Operations';
import { pageHead, requireCompanyId, useLatestDiagnostic, useProfile, useSubscription } from '@/features/client-app/data';
import { buildFollowUps } from '@/features/client-app/dashboard';
import { canUse } from '@/features/client-app/entitlements';
import { PaidAccess } from '@/features/client-app/PaidAccess';

export const Route = createFileRoute('/_authenticated/app/')({ head: pageHead('Dashboard'), component: Dashboard });

function Dashboard() {
  const profile = useProfile();
  const diag = useLatestDiagnostic();
  const sub = useSubscription();
  const operational = canUse(sub.data, 'dashboard:operational');
  const counts = useQuery({
    queryKey: ['dashboard-counts'],
    enabled: operational,
    queryFn: async () => {
      const companyId = await requireCompanyId();
      const [o, t] = await Promise.all([
        supabase.from('opportunities').select('id,name,stage,value,next_action').eq('company_id', companyId),
        supabase.from('tasks').select('id,title,done,due_date').eq('company_id', companyId),
      ]);
      if (o.error) throw o.error; if (t.error) throw t.error;
      const followUps = buildFollowUps(o.data, t.data);
      return { open: o.data.filter(x => !['ganho', 'perdido'].includes(x.stage)).length, won: o.data.filter(x => x.stage === 'ganho').length, pending: t.data.filter(x => !x.done).length, total: o.data.length + t.data.length, opportunities: o.data, tasks: t.data, followUps };
    },
  });
  const conversations = useQuery({
    queryKey: ['dashboard-conversations'],
    enabled: operational,
    queryFn: async () => {
      const { data: companyId, error: companyError } = await supabase.rpc('my_company_id');
      if (companyError || !companyId) throw new Error('Não foi possível identificar sua empresa.');
      const [{ data, error }, total] = await Promise.all([
        supabase.from('wa_conversations').select('id,contact_id,ai_paused,last_message_at').eq('company_id', companyId).order('last_message_at', { ascending: false }).limit(20),
        supabase.from('wa_conversations').select('id', { count: 'exact', head: true }).eq('company_id', companyId),
      ]);
      if (error) throw error; if (total.error) throw total.error;
      const contactIds = [...new Set(data.map(x => x.contact_id))];
      if (!contactIds.length) return { items: [], total: total.count ?? 0 };
      const { data: contacts, error: contactError } = await supabase.from('wa_contacts').select('id,name,wa_id').in('id', contactIds);
      if (contactError) throw contactError;
      const byId = new Map((contacts ?? []).map(c => [c.id, c]));
      return { items: data.map(c => ({ ...c, contact: byId.get(c.contact_id) ?? null })), total: total.count ?? data.length };
    },
  });
  const r = diag.data?.result;
  const hasRecords = (counts.data?.total ?? 0) > 0 || (conversations.data?.total ?? 0) > 0;
  return <>
    <h1 className="section-title">Olá{profile.data?.full_name ? `, ${profile.data.full_name.split(' ')[0]}` : ''}</h1>
    <p className="cd-small">{profile.data?.company_name}</p>
    <div className="ops-real-context"><div><h2>Sua operação, em perspectiva.</h2><p>Contexto, oportunidades e próximos passos da sua empresa.</p></div><Status tone="brand">Sua conta</Status></div>
    <div className="cd-grid app-gap">
      <article className="cd-card">
        <h2><Gauge size={16} />ADVEXON Score</h2>
        {diag.isLoading ? <p role="status"><Loader2 className="cd-spin" />Carregando diagnóstico…</p> : diag.isError ? <div role="alert"><p>Erro ao carregar o diagnóstico.</p><Button variant="ghost" onClick={() => diag.refetch()}>Tentar novamente</Button></div> : r ? <>
          <strong className="cd-big gradient-text">{r.score}</strong> <span className="cd-class">{r.classification}</span>
          <ul className="cd-cats">{categories.map(c => <li key={c}><span>{c}</span><div className="cd-bar"><i style={{ width: `${r.categories[c]}%` }} /></div><b>{r.categories[c]}</b></li>)}</ul>
          <p className="cd-small">Agente recomendado: <b>{r.firstAgent}</b></p>
          <Link to="/app/diagnostico" className="nav-link">Ver diagnóstico e recomendação</Link>
        </> : <div className="cd-empty"><p>Você ainda não fez o diagnóstico.</p><Button asChild variant="nexa"><Link to="/app/diagnostico">Fazer diagnóstico<ArrowRight /></Link></Button><span className="cd-small">Cerca de 2 minutos.</span></div>}
      </article>
       <PaidAccess feature="dashboard:operational"><article className="cd-card">
        <h2>Indicadores</h2>
        {counts.isLoading || conversations.isLoading ? <p role="status"><Loader2 className="cd-spin" />Carregando indicadores…</p> : counts.isError || conversations.isError ? <div role="alert"><p>Erro ao carregar indicadores.</p><Button variant="ghost" onClick={() => { counts.refetch(); conversations.refetch(); }}>Tentar novamente</Button></div> : !hasRecords
          ? <div className="cd-empty"><p>Sem dados ainda. Os indicadores aparecem quando houver conversas, oportunidades e tarefas na sua conta.</p><Link to="/app/vendas" className="nav-link">Registrar primeira oportunidade</Link></div>
          : <div className="cd-metrics"><div><strong>{conversations.data?.total ?? 0}</strong><span>Conversas</span></div><div><strong>{counts.data?.open ?? 0}</strong><span>Oportunidades abertas</span></div><div><strong>{counts.data?.followUps.length ?? 0}</strong><span>Follow-ups pendentes</span></div><div><strong>{counts.data?.won ?? 0}</strong><span>Ganhas</span></div></div>}
       </article></PaidAccess>
       {operational && hasRecords && <section className="cd-wide ops-two-columns">
        <div className="ops-section"><h2>Conversas recentes</h2><div className="ops-next-list">
          {conversations.data?.items.slice(0, 4).map(c => <div key={c.id}><div><b>{c.contact?.name || c.contact?.wa_id || 'Contato'}</b><p>{c.ai_paused ? 'Atendimento humano' : 'IA habilitada na conversa'} · {new Date(c.last_message_at).toLocaleString('pt-BR')}</p></div><Link to="/app/atendimento" className="nav-link">Abrir<ArrowRight size={14}/></Link></div>)}
          {!conversations.data?.items.length && <p className="ops-empty">Nenhuma conversa ainda. Elas aparecem aqui quando o atendimento receber mensagens.</p>}
        </div></div>
        <div className="ops-section"><h2>Follow-ups</h2><div className="ops-next-list">
          {counts.data?.followUps.slice(0, 4).map(f => <div key={f.id}><div><b>{f.title}</b><p>{f.detail}</p></div><Link to={f.href} className="nav-link">Ver<ArrowRight size={14}/></Link></div>)}
          {!counts.data?.followUps.length && <p className="ops-empty">Nenhum follow-up pendente. Defina a próxima ação nas oportunidades ou crie uma tarefa.</p>}
        </div></div>
      </section>}
      {r && <article className="cd-card cd-wide">
        <h2>Pontos de atenção e oportunidades de IA</h2>
        <div className="cd-two"><ul>{r.findings.map(f => <li key={f}>{f}</li>)}</ul><ul>{r.opportunities.map(o => <li key={o}>{o}</li>)}</ul></div>
        <p className="cd-small">Potencial qualitativo, não é previsão financeira.</p>
      </article>}
      <article className="cd-card cd-wide">
        <h2>Equipe IA</h2>
        <OperationFlow/>
        <ul className="cd-list">{agents.map(a => <li key={a.id}><span><b>{a.name}</b> — {a.role}</span><Link to="/app/agentes/$id" params={{ id: a.id }} className="nav-link">Abrir<ArrowRight size={14} /></Link></li>)}</ul>
      </article>
    </div>
  </>;
}
