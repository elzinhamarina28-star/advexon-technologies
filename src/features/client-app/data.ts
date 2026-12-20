import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { recommend } from '../diagnostic/recommendations';
import type { Answers } from '../diagnostic/score';
import { parseAccountPlanUsage, parseSubscription } from './entitlements';

export async function requireUserId() {
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) throw new Error('Sessão expirada. Entre novamente.');
  return data.user.id;
}

/** Active company for the signed-in user; quotas and records are company-scoped. */
export async function requireCompanyId() {
  await requireUserId();
  const { data, error } = await supabase.rpc('my_company_id');
  if (error || !data) throw new Error('Não foi possível identificar sua empresa.');
  return data;
}

export const useAuthUser = () => useQuery({ queryKey: ['auth-user'], queryFn: async () => (await supabase.auth.getUser()).data.user });

export const useProfile = () => useQuery({
  queryKey: ['profile'],
  queryFn: async () => {
    const id = await requireUserId();
    const { data, error } = await supabase.from('profiles').select('*').eq('id', id).maybeSingle();
    if (error) throw error;
    return data;
  },
});

export const useLatestDiagnostic = () => useQuery({
  queryKey: ['diagnostic-latest'],
  queryFn: async () => {
    const id = await requireUserId();
    const { data, error } = await supabase.from('diagnostics').select('answers, created_at').eq('user_id', id).order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (error) throw error;
    if (!data) return null;
    const answers = data.answers as Answers;
    return { createdAt: data.created_at, answers, result: recommend(answers) };
  },
});

export const useSubscription = () => useQuery({
  queryKey: ['subscription'],
  queryFn: async () => {
    await requireUserId();
    const { data, error } = await supabase.rpc('get_effective_subscription');
    if (error) throw error;
    return parseSubscription(data);
  },
});

/** Monthly AI interaction counter and catalog limits for the user's company (member-scoped RPC). */
export const useAccountPlanUsage = () => useQuery({
  queryKey: ['account-plan-usage'],
  queryFn: async () => {
    await requireUserId();
    const { data, error } = await supabase.rpc('get_account_plan_usage');
    if (error) throw error;
    return parseAccountPlanUsage(data);
  },
});

export async function saveDiagnostic(answers: Answers) {
  const user_id = await requireUserId();
  const r = recommend(answers);
  const { error } = await supabase.from('diagnostics').insert({ user_id, answers, score: r.score, classification: r.classification, categories: r.categories, first_agent: r.firstAgent });
  if (error) throw error;
}

export const pageHead = (title: string) => () => ({ meta: [{ title: `${title} | ADVEXON` }, { name: 'description', content: `Área do cliente ADVEXON — ${title}.` }, { property: 'og:title', content: `${title} | ADVEXON` }, { property: 'og:description', content: `Área do cliente ADVEXON — ${title}.` }, { property: 'og:type', content: 'website' }, { name: 'twitter:card', content: 'summary' }, { name: 'robots', content: 'noindex' }] });
