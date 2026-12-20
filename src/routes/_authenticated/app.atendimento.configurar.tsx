import { createFileRoute } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Loader2, Save } from 'lucide-react';
import { Link } from '@tanstack/react-router';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { pageHead } from '@/features/client-app/data';

export const Route = createFileRoute('/_authenticated/app/atendimento/configurar')({ head: pageHead('Configurar atendimento'), component: Settings });

function Settings() {
  const qc = useQueryClient();
  const [aiEnabled, setAiEnabled] = useState(true);
  const [prompt, setPrompt] = useState('');
  const [hours, setHours] = useState('');
  const [address, setAddress] = useState('');
  const [knowledge, setKnowledge] = useState('');
  const [handoff, setHandoff] = useState('Vou chamar uma pessoa da equipe para continuar seu atendimento.');
  const [notice, setNotice] = useState('');
  const company = useQuery({ queryKey: ['wa-company-id'], queryFn: async () => {
    const { data, error } = await supabase.rpc('my_company_id');
    if (error || !data) throw new Error('Não foi possível identificar sua empresa.');
    return data;
  }});
  const channel = useQuery({ queryKey: ['wa-channel', company.data], enabled: !!company.data, queryFn: async () => {
    // select('*') keeps the page working before migration 0012 (address/knowledge) is applied.
    const { data, error } = await supabase.from('wa_channels').select('*').eq('company_id', company.data!).maybeSingle();
    if (error) throw error;
    return data;
  }});
  const role = useQuery({ queryKey: ['wa-my-role', company.data], enabled: !!company.data, queryFn: async () => {
    const { data: auth } = await supabase.auth.getUser();
    if (!auth.user) return null;
    const { data, error } = await supabase.from('company_members').select('role').eq('company_id', company.data!).eq('user_id', auth.user.id).maybeSingle();
    if (error) throw error;
    return data?.role ?? null;
  }});
  const isOwner = role.data === 'owner';
  useEffect(() => {
    if (!channel.data) return;
    setAiEnabled(channel.data.ai_enabled);
    setPrompt(channel.data.prompt);
    setHours(channel.data.business_hours);
    setAddress(channel.data.business_address ?? '');
    setKnowledge(channel.data.knowledge_base ?? '');
    setHandoff(channel.data.handoff_message);
  }, [channel.data]);
  const save = useMutation({ mutationFn: async () => {
    if (!company.data) throw new Error('Empresa não identificada.');
    if (!handoff.trim()) throw new Error('Informe a mensagem de encaminhamento para humano.');
    const base = { company_id: company.data, ai_enabled: aiEnabled, prompt: prompt.trim().slice(0, 3000), business_hours: hours.trim().slice(0, 500), handoff_message: handoff.trim().slice(0, 500), updated_at: new Date().toISOString() };
    const { error } = await supabase.from('wa_channels').upsert({ ...base, business_address: address.trim().slice(0, 500), knowledge_base: knowledge.trim().slice(0, 8000) }, { onConflict: 'company_id' });
    if (!error) return 'full' as const;
    // Before migration 0012 the new columns do not exist yet: save the rest and say so.
    if (error.code === '42703' || error.code === 'PGRST204') {
      const { error: retryError } = await supabase.from('wa_channels').upsert(base, { onConflict: 'company_id' });
      if (!retryError) return 'partial' as const;
    }
    throw error;
  }, onSuccess: result => {
    setNotice(result === 'full' ? 'Configurações salvas. A Athena do simulador já usa estes dados da sua empresa.' : 'Configurações salvas, exceto endereço e base de conhecimento, que aguardam a atualização do banco de dados.');
    qc.invalidateQueries({ queryKey: ['wa-channel'] });
  }, onError: () => setNotice('Não foi possível salvar. Somente o proprietário da empresa altera estas configurações.') });
  return <>
    <div className="flex flex-wrap items-start justify-between gap-3"><div><h1 className="section-title">Configurar atendimento</h1><p className="cd-small">Defina como a IA responde às mensagens simuladas da sua empresa.</p></div><Button variant="outline" asChild><Link to="/app/atendimento"><ArrowLeft size={16}/> Voltar ao atendimento</Link></Button></div>
    {company.isLoading || channel.isLoading ? <div className="cd-card"><Loader2 className="cd-spin"/> Carregando configurações…</div>
      : company.isError || channel.isError ? <p role="alert" className="cd-card">Não foi possível carregar as configurações.</p>
      : <form className="cd-card app-form app-gap" onSubmit={e => { e.preventDefault(); save.mutate(); }}>
        <div className="flex flex-wrap items-center justify-between gap-3"><h2>Athena — atendente de IA</h2><label className="flex items-center gap-2"><input type="checkbox" checked={aiEnabled} disabled={!isOwner} onChange={e => setAiEnabled(e.target.checked)}/> IA ligada</label></div>
        {!role.isLoading && !isOwner && <p className="cd-small" role="status">Você pode testar a Athena no simulador, mas somente o proprietário da empresa altera estas configurações.</p>}
        {!prompt.trim() && !knowledge.trim() && <p className="cd-small" role="status">Nenhuma instrução ou base de conhecimento cadastrada ainda: a Athena só responde horário, endereço e encaminhamento para humano, sem inventar informações da empresa.</p>}
        <label>Instruções para a Athena<textarea value={prompt} disabled={!isOwner} onChange={e => setPrompt(e.target.value)} maxLength={3000} rows={5} placeholder="Ex.: responda com cordialidade, não forneça diagnósticos e encaminhe urgências para a equipe." /></label>
        <label>Base de conhecimento da empresa<textarea value={knowledge} disabled={!isOwner} onChange={e => setKnowledge(e.target.value)} maxLength={8000} rows={6} placeholder="Serviços, produtos, formas de pagamento e informações que a Athena pode usar. Ela não inventa o que não estiver aqui." /></label>
        <label>Horário de atendimento<textarea value={hours} disabled={!isOwner} onChange={e => setHours(e.target.value)} maxLength={500} rows={2} placeholder="Ex.: segunda a sexta, 9h às 18h." /></label>
        <label>Endereço<textarea value={address} disabled={!isOwner} onChange={e => setAddress(e.target.value)} maxLength={500} rows={2} placeholder="Endereço que a Athena pode informar ao cliente." /></label>
        <label>Mensagem de encaminhamento para humano<textarea value={handoff} disabled={!isOwner} onChange={e => setHandoff(e.target.value)} required maxLength={500} rows={2}/></label>
        <div className="cd-card"><b>Conexão oficial: ainda não configurada</b><p className="cd-small">O botão de conexão será habilitado depois da verificação do negócio, da configuração de Embedded Signup e da aprovação das permissões pela Meta. Estas configurações só controlam o simulador.</p></div>
        <Button variant="nexa" type="submit" disabled={save.isPending || !company.data || !isOwner}>{save.isPending ? <Loader2 className="cd-spin"/> : <Save size={16}/>} Salvar configurações</Button>
      </form>}
    {notice && <p role="status" className="cd-card app-gap">{notice}</p>}
  </>;
}
