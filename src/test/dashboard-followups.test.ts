import { describe, expect, it } from 'vitest';
import { buildFollowUps } from '@/features/client-app/dashboard';

describe('dashboard follow-ups come only from real account records', () => {
  it('returns an empty list when the account has no records', () => {
    expect(buildFollowUps([], [])).toEqual([]);
  });

  it('orders dated tasks by due date, then opportunity next actions, then undated tasks', () => {
    const followUps = buildFollowUps(
      [
        { id: '1', name: 'Padaria Central', stage: 'novo', next_action: 'Enviar proposta' },
        { id: '2', name: 'Cliente ganho', stage: 'ganho', next_action: 'Não deve aparecer' },
        { id: '3', name: 'Sem próxima ação', stage: 'qualificado', next_action: '  ' },
        { id: '4', name: 'Cliente perdido', stage: 'perdido', next_action: 'Não deve aparecer' },
      ],
      [
        { id: 'a', title: 'Ligar amanhã', done: false, due_date: '2026-12-22' },
        { id: 'b', title: 'Enviar contrato', done: false, due_date: '2026-12-21' },
        { id: 'c', title: 'Já feita', done: true, due_date: '2026-12-20' },
        { id: 'd', title: 'Organizar arquivos', done: false, due_date: null },
      ],
    );
    expect(followUps.map(f => f.title)).toEqual(['Enviar contrato', 'Ligar amanhã', 'Padaria Central', 'Organizar arquivos']);
    expect(followUps[0]).toMatchObject({ kind: 'tarefa', detail: 'Prazo: 21/12/2026', href: '/app/organizacao' });
    expect(followUps[2]).toMatchObject({ kind: 'oportunidade', detail: 'Enviar proposta', href: '/app/vendas' });
  });
});
