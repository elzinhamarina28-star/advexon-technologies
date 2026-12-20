import { webcrypto } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';
import { meteredGemini } from '@/features/shared/metered-gemini';
const { call, configured, update } = vi.hoisted(() => ({ call: vi.fn(), configured: vi.fn(() => true), update: vi.fn() }));
vi.mock('@/features/shared/gemini', () => ({ callGemini: call, geminiConfigured: configured }));
vi.mock('@/integrations/supabase/client.server', () => ({ supabaseAdmin: { from: () => ({ update }) } }));
vi.stubGlobal('crypto', webcrypto);
const rpc = vi.fn();
const client = { rpc } as unknown as SupabaseClient<Database>;
const invoke = () => meteredGemini(client, 'owner', 'request', 'O ETHAN', 'prompt', [{ role: 'user', content: 'Olá' }], undefined, 'ethan');
beforeEach(() => {
  vi.clearAllMocks(); configured.mockReturnValue(true);
  const chain = { eq: vi.fn(), select: vi.fn() };
  chain.eq.mockReturnValue(chain);
  chain.select.mockResolvedValue({ data: [{ request_id: 'request' }], error: null });
  update.mockReturnValue(chain);
});
describe('server-metered AI delivery', () => {
  it('without a server key reserves no quota and fakes no reply', async () => {
    configured.mockReturnValue(false);
    const res = await invoke();
    expect(res).toMatchObject({ ok: false, code: 'not_configured' });
    expect(rpc).not.toHaveBeenCalled(); expect(call).not.toHaveBeenCalled(); expect(update).not.toHaveBeenCalled();
  });
  it('does not call Gemini when monthly quota is exhausted', async () => {
    rpc.mockResolvedValue({ data: { allowed: false, reason: 'limit' }, error: null });
    expect(await invoke()).toEqual({ ok: false, error: 'Sua empresa atingiu o limite mensal de interações do plano.' });
    expect(call).not.toHaveBeenCalled();
  });
  it('replays an existing reply without another provider call or count', async () => {
    rpc.mockResolvedValue({ data: { allowed: false, reason: 'completed', reply: 'Resposta salva' }, error: null });
    expect(await invoke()).toEqual({ ok: true, reply: 'Resposta salva' });
    expect(call).not.toHaveBeenCalled(); expect(update).not.toHaveBeenCalled();
  });
  it('blocks simultaneous duplicate pending requests with a clear notice', async () => {
    rpc.mockResolvedValue({ data: { allowed: false, reason: 'pending' }, error: null });
    expect(await invoke()).toEqual({ ok: false, error: 'Esta solicitação já está sendo processada. Aguarde alguns instantes.' });
    expect(call).not.toHaveBeenCalled();
  });
  it('rejects a reused request id with different content', async () => {
    rpc.mockResolvedValue({ data: { allowed: false, reason: 'conflict' }, error: null });
    expect((await invoke()).ok).toBe(false); expect(call).not.toHaveBeenCalled();
  });
  it('passes the agent id so the database enforces the company agent limit', async () => {
    rpc.mockResolvedValue({ data: { allowed: false, reason: 'agent' }, error: null });
    const res = await invoke();
    expect(res).toEqual({ ok: false, error: 'Este agente não está incluído no plano da sua empresa.' });
    expect(rpc).toHaveBeenCalledWith('reserve_ai_interaction', expect.objectContaining({ agent_id: 'ethan' }));
    expect(call).not.toHaveBeenCalled();
  });
  it('binds the fingerprint to agent and company prompt, not only the messages', async () => {
    rpc.mockResolvedValue({ data: { allowed: false, reason: 'limit' }, error: null });
    await invoke();
    await meteredGemini(client, 'owner', 'request', 'A ATHENA', 'prompt', [{ role: 'user', content: 'Olá' }], undefined, 'athena');
    await meteredGemini(client, 'owner', 'request', 'O ETHAN', 'outra empresa', [{ role: 'user', content: 'Olá' }], undefined, 'ethan');
    const hashes = rpc.mock.calls.map(c => (c[1] as { content_hash: string }).content_hash);
    expect(new Set(hashes).size).toBe(3);
    expect(hashes[0]).toMatch(/^[0-9a-f]{64}$/);
  });
  it('records success as completed under the same reservation', async () => {
    rpc.mockResolvedValue({ data: { allowed: true }, error: null });
    call.mockResolvedValue({ ok: true, reply: 'Resposta' });
    expect(await invoke()).toEqual({ ok: true, reply: 'Resposta' });
    expect(update).toHaveBeenCalledWith({ status: 'completed', reply: 'Resposta' });
  });
  it('records failures as failed, releasing the reservation', async () => {
    rpc.mockResolvedValue({ data: { allowed: true }, error: null }); call.mockResolvedValue({ ok: false, error: 'Indisponível' });
    expect((await invoke()).ok).toBe(false); expect(update).toHaveBeenCalledWith({ status: 'failed', reply: null });
  });
  it('still releases the reservation if the provider call throws', async () => {
    rpc.mockResolvedValue({ data: { allowed: true }, error: null }); call.mockRejectedValue(new Error('boom'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await invoke()).ok).toBe(false); expect(update).toHaveBeenCalledWith({ status: 'failed', reply: null });
    vi.restoreAllMocks();
  });
});
