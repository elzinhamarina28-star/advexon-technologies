import { createFileRoute } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Loader2, Save } from 'lucide-react';
import { Link } from '@tanstack/react-router';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { pageHead } from '@/features/client-app/data';
import { parseEmbeddedSignupSession } from '@/features/whatsapp/attendant-rules';
import { completeWhatsAppConnection, disconnectWhatsApp, getWhatsAppConnectionStatus } from '@/features/whatsapp/whatsapp.functions';

declare global {
  interface Window {
    FB?: {
      init: (opts: Record<string, unknown>) => void;
      login: (cb: (response: { authResponse?: { code?: string } }) => void, opts: Record<string, unknown>) => void;
    };
    fbAsyncInit?: () => void;
  }
}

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
    // Explicit columns only: the encrypted token column is never readable by
    // authenticated (migration 0013). Fallback keeps pre-0012 rows loading.
    const full = await supabase.from('wa_channels')
      .select('ai_enabled,prompt,business_hours,business_address,knowledge_base,handoff_message')
      .eq('company_id', company.data!).maybeSingle();
    if (!full.error) return full.data;
    if (full.error.code !== '42703' && full.error.code !== 'PGRST204') throw full.error;
    const { data, error } = await supabase.from('wa_channels')
      .select('ai_enabled,prompt,business_hours,handoff_message')
      .eq('company_id', company.data!).maybeSingle();
    if (error) throw error;
    return data ? { ...data, business_address: '', knowledge_base: '' } : data;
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
        <Button variant="nexa" type="submit" disabled={save.isPending || !company.data || !isOwner}>{save.isPending ? <Loader2 className="cd-spin"/> : <Save size={16}/>} Salvar configurações</Button>
      </form>}
    <ConnectionCard isOwner={isOwner} onNotice={setNotice} />
    {notice && <p role="status" className="cd-card app-gap">{notice}</p>}
  </>;
}

const STATUS_LABEL: Record<string, string> = {
  simulado: 'Simulador', pendente: 'Conexão pendente', ativo: 'Ativo',
  erro: 'Erro na conexão', desconectado: 'Desconectado',
};

/** Official WhatsApp connection (Embedded Signup). The button only exists
 * when the public Meta identifiers are configured; otherwise the honest
 * "em configuração" state shows and the simulator keeps working. */
function ConnectionCard({ isOwner, onNotice }: { isOwner: boolean; onNotice: (msg: string) => void }) {
  const qc = useQueryClient();
  const [pin, setPin] = useState('');
  const [connecting, setConnecting] = useState(false);
  const sessionRef = useRef<{ wabaId: string; phoneNumberId: string } | null>(null);
  const publicAppId = import.meta.env['VITE_META_APP_ID'] as string | undefined;
  const configId = import.meta.env['VITE_WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID'] as string | undefined;
  const graphVersion = (import.meta.env['VITE_META_GRAPH_API_VERSION'] as string | undefined) || 'v23.0';
  const status = useQuery({ queryKey: ['wa-connection-status'], queryFn: () => getWhatsAppConnectionStatus() });
  const configured = !!(publicAppId && configId && status.data?.configured);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!/(^|\.)facebook\.com$/.test(new URL(event.origin).hostname)) return;
      let data: unknown = event.data;
      if (typeof data === 'string') { try { data = JSON.parse(data); } catch { return; } }
      const session = parseEmbeddedSignupSession(data);
      if (session) sessionRef.current = session;
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  const finish = useMutation({
    mutationFn: (input: { code: string; wabaId: string; phoneNumberId: string; pin: string }) =>
      completeWhatsAppConnection({ data: input }),
    onSuccess: result => {
      onNotice(result.notice);
      setPin('');
      qc.invalidateQueries({ queryKey: ['wa-connection-status'] });
      qc.invalidateQueries({ queryKey: ['wa-channel'] });
    },
    onError: (error: Error) => onNotice(error.message || 'Não foi possível concluir a conexão com a Meta.'),
    onSettled: () => setConnecting(false),
  });
  const disconnect = useMutation({
    mutationFn: () => disconnectWhatsApp(),
    onSuccess: result => {
      onNotice(result.notice);
      qc.invalidateQueries({ queryKey: ['wa-connection-status'] });
      qc.invalidateQueries({ queryKey: ['wa-channel'] });
    },
    onError: (error: Error) => onNotice(error.message || 'Não foi possível desconectar.'),
  });

  const launch = () => {
    if (!publicAppId || !configId) return;
    if (!/^\d{6}$/.test(pin)) { onNotice('Informe o PIN de verificação em duas etapas com 6 dígitos antes de conectar. Guarde esse PIN: ele não fica salvo aqui.'); return; }
    setConnecting(true);
    sessionRef.current = null;
    const start = () => {
      window.FB?.init({ appId: publicAppId, autoLogAppEvents: true, xfbml: true, version: graphVersion });
      window.FB?.login(response => {
        const code = response.authResponse?.code;
        const session = sessionRef.current;
        if (!code || !session) {
          setConnecting(false);
          onNotice('A conexão não foi concluída na Meta. Nenhum canal foi ativado; tente novamente.');
          return;
        }
        finish.mutate({ code, wabaId: session.wabaId, phoneNumberId: session.phoneNumberId, pin });
      }, { config_id: configId, response_type: 'code', override_default_response_type: true, extras: { setup: {} } });
    };
    if (window.FB) start();
    else {
      window.fbAsyncInit = start;
      const script = document.createElement('script');
      script.src = 'https://connect.facebook.net/pt_BR/sdk.js';
      script.async = true;
      script.defer = true;
      script.crossOrigin = 'anonymous';
      script.onerror = () => { setConnecting(false); onNotice('Não foi possível carregar o componente da Meta. Verifique sua conexão e tente novamente.'); };
      document.body.appendChild(script);
    }
  };

  const current = status.data?.status ?? 'simulado';
  return <div className="cd-card app-form app-gap">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2>Conexão oficial do WhatsApp</h2>
      <span className="cd-tag">{STATUS_LABEL[current] ?? current}</span>
    </div>
    {!configured
      ? <p className="cd-small">Conexão oficial: em configuração. O botão de conexão será habilitado depois da verificação do negócio, da configuração de Embedded Signup e da aprovação das permissões pela Meta. O simulador continua utilizável normalmente.</p>
      : <>
        {current === 'ativo'
          ? <p className="cd-small">Número conectado{status.data?.displayPhone ? `: ${status.data.displayPhone}` : ''}. As mensagens reais chegam na caixa de entrada e a Athena responde automaticamente nos planos GROWTH e PRO.</p>
          : <p className="cd-small">Conecte o número da sua empresa pelo fluxo oficial da Meta. Disponível nos planos GROWTH e PRO; o simulador continua disponível em qualquer plano com a Athena.</p>}
        {status.data?.connectionError && current !== 'ativo' && <p className="cd-small" role="status">{status.data.connectionError}</p>}
        {!isOwner && <p className="cd-small" role="status">Somente o proprietário da empresa pode conectar ou desconectar o WhatsApp oficial.</p>}
        {isOwner && !status.data?.planEligible && current !== 'ativo' && <p className="cd-small" role="status">Seu plano atual não inclui o WhatsApp oficial (GROWTH ou PRO com acesso ativo).</p>}
        {isOwner && current === 'ativo'
          ? <Button variant="outline" type="button" disabled={disconnect.isPending} onClick={() => disconnect.mutate()}>
              {disconnect.isPending && <Loader2 className="cd-spin"/>} Desconectar WhatsApp
            </Button>
          : isOwner && status.data?.planEligible && <>
            <label>PIN de verificação em duas etapas (6 dígitos)
              <input value={pin} onChange={e => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="off" placeholder="Crie ou informe o PIN atual do número" />
            </label>
            <p className="cd-small">Se o número ainda não tem PIN, o informado passa a valer. Guarde-o: ele é usado só no registro do número e não fica salvo aqui.</p>
            <Button variant="nexa" type="button" disabled={connecting || finish.isPending} onClick={launch}>
              {(connecting || finish.isPending) && <Loader2 className="cd-spin"/>} Conectar WhatsApp
            </Button>
          </>}
      </>}
  </div>;
}
