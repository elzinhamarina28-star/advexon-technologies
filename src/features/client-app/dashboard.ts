// Follow-ups are derived only from the account's real records: open opportunities
// with a defined next action and pending tasks. No demo data enters the signed-in panel.
export type DashboardOpportunity = { id: string; name: string; stage: string; next_action: string | null };
export type DashboardTask = { id: string; title: string; done: boolean; due_date: string | null };

export type FollowUp = {
  id: string;
  kind: 'oportunidade' | 'tarefa';
  title: string;
  detail: string;
  href: '/app/vendas' | '/app/organizacao';
};

const CLOSED_STAGES = ['ganho', 'perdido'];

export function buildFollowUps(opportunities: DashboardOpportunity[], tasks: DashboardTask[]): FollowUp[] {
  const datedTasks = tasks
    .filter(task => !task.done && task.due_date)
    .sort((a, b) => a.due_date!.localeCompare(b.due_date!))
    .map<FollowUp>(task => ({
      id: `task-${task.id}`,
      kind: 'tarefa',
      title: task.title,
      detail: `Prazo: ${task.due_date!.split('-').reverse().join('/')}`,
      href: '/app/organizacao',
    }));
  const opportunityFollowUps = opportunities
    .filter(opportunity => !CLOSED_STAGES.includes(opportunity.stage) && opportunity.next_action?.trim())
    .map<FollowUp>(opportunity => ({
      id: `opp-${opportunity.id}`,
      kind: 'oportunidade',
      title: opportunity.name,
      detail: opportunity.next_action!.trim(),
      href: '/app/vendas',
    }));
  const undatedTasks = tasks
    .filter(task => !task.done && !task.due_date)
    .map<FollowUp>(task => ({
      id: `task-${task.id}`,
      kind: 'tarefa',
      title: task.title,
      detail: 'Sem prazo definido',
      href: '/app/organizacao',
    }));
  return [...datedTasks, ...opportunityFollowUps, ...undatedTasks];
}
