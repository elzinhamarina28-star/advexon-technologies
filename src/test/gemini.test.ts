import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { callGemini, geminiConfigured, geminiModel } from '@/features/shared/gemini';

// All provider traffic is stubbed: no real Gemini call is made in tests.
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const okReply = (text = 'Olá! Como posso ajudar?') =>
  json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'pensando', thought: true }, { text }] } }] });
const msg = [{ role: 'user' as const, content: 'Oi' }];
const opts = (fetchFn: typeof fetch) => ({ fetchFn, retryDelayMs: 0 });

beforeEach(() => { vi.stubEnv('GEMINI_API_KEY', ' test-key '); vi.stubEnv('GEMINI_MODEL', ''); vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('gemini configuration state', () => {
  it('reports configured as a boolean and treats blank keys as missing', async () => {
    expect(geminiConfigured()).toBe(true);
    vi.stubEnv('GEMINI_API_KEY', '   ');
    expect(geminiConfigured()).toBe(false);
    const fetchFn = vi.fn();
    const res = await callGemini('A ATHENA', 'prompt', msg, undefined, opts(fetchFn as never));
    expect(res).toMatchObject({ ok: false, code: 'not_configured' });
    expect(fetchFn).not.toHaveBeenCalled();
  });
  it('keeps the default model, allows GEMINI_MODEL override and explicit model wins', () => {
    expect(geminiModel()).toBe('gemini-3.7-flash');
    vi.stubEnv('GEMINI_MODEL', 'modelo-da-conta');
    expect(geminiModel()).toBe('modelo-da-conta');
    expect(geminiModel('explicito')).toBe('explicito');
  });
  it('rejects an invalid model name without calling the provider', async () => {
    const fetchFn = vi.fn();
    const res = await callGemini('A ATHENA', 'prompt', msg, '../escape', opts(fetchFn as never));
    expect(res).toMatchObject({ ok: false, code: 'model_unavailable' });
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

describe('gemini success and input limits', () => {
  it('returns the reply, sends the trimmed key as header and caps input', async () => {
    const fetchFn = vi.fn(async () => okReply());
    const many = Array.from({ length: 40 }, (_, i) => ({ role: i % 2 ? 'assistant' as const : 'user' as const, content: 'x'.repeat(3000) }));
    const res = await callGemini('A ATHENA', 'p'.repeat(20000), many, undefined, opts(fetchFn as never));
    expect(res).toEqual({ ok: true, reply: 'Olá! Como posso ajudar?' });
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain('/models/gemini-3.7-flash:generateContent');
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('test-key');
    const body = JSON.parse(String(init.body));
    expect(body.contents.length).toBeLessThanOrEqual(30);
    expect(body.contents[0].role).toBe('user');
    expect(body.systemInstruction.parts[0].text.length).toBe(16000);
    expect(body.generationConfig.maxOutputTokens).toBe(800);
  });
  it('does not call the provider for an empty conversation', async () => {
    const fetchFn = vi.fn();
    const res = await callGemini('A ATHENA', 'prompt', [{ role: 'user', content: '  ' }], undefined, opts(fetchFn as never));
    expect(res).toMatchObject({ ok: false, code: 'invalid_request' });
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

describe('gemini error classes', () => {
  const cases: Array<[string, () => Response, string]> = [
    ['400 invalid key', () => json({ error: { status: 'INVALID_ARGUMENT', details: [{ reason: 'API_KEY_INVALID' }] } }, 400), 'invalid_key'],
    ['400 generic', () => json({ error: { status: 'INVALID_ARGUMENT' } }, 400), 'invalid_request'],
    ['401', () => json({}, 401), 'invalid_key'],
    ['403', () => json({}, 403), 'forbidden'],
    ['404 model', () => json({}, 404), 'model_unavailable'],
  ];
  it.each(cases)('%s maps to a clear PT-BR error without retry', async (_label, make, code) => {
    const fetchFn = vi.fn(async () => make());
    const res = await callGemini('A ATHENA', 'prompt', msg, undefined, opts(fetchFn as never));
    expect(res).toMatchObject({ ok: false, code });
    if (!res.ok) expect(res.error).not.toContain('test-key');
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
  it('retries 429 once and succeeds without a second reservation upstream', async () => {
    const fetchFn = vi.fn()
      .mockResolvedValueOnce(json({}, 429, { 'retry-after': '0' }))
      .mockResolvedValueOnce(okReply('Depois do limite'));
    const res = await callGemini('A ATHENA', 'prompt', msg, undefined, opts(fetchFn as never));
    expect(res).toEqual({ ok: true, reply: 'Depois do limite' });
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });
  it('stops after one retry on persistent 429 and 5xx', async () => {
    for (const [status, code] of [[429, 'rate_limited'], [503, 'provider_unavailable']] as const) {
      const fetchFn = vi.fn(async () => json({}, status, { 'retry-after': '0' }));
      const res = await callGemini('A ATHENA', 'prompt', msg, undefined, opts(fetchFn as never));
      expect(res).toMatchObject({ ok: false, code });
      expect(fetchFn).toHaveBeenCalledTimes(2);
    }
  });
  it('retries a transient 503 and succeeds', async () => {
    const fetchFn = vi.fn().mockResolvedValueOnce(json({}, 503)).mockResolvedValueOnce(okReply());
    expect((await callGemini('A ATHENA', 'prompt', msg, undefined, opts(fetchFn as never))).ok).toBe(true);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });
  it('never retries timeout or network failures (ambiguous provider outcome)', async () => {
    const timeout = vi.fn(async () => { throw Object.assign(new Error('t'), { name: 'TimeoutError' }); });
    expect(await callGemini('A ATHENA', 'prompt', msg, undefined, opts(timeout as never)))
      .toMatchObject({ ok: false, code: 'timeout' });
    expect(timeout).toHaveBeenCalledTimes(1);
    const network = vi.fn(async () => { throw new Error('down'); });
    expect(await callGemini('A ATHENA', 'prompt', msg, undefined, opts(network as never)))
      .toMatchObject({ ok: false, code: 'network' });
    expect(network).toHaveBeenCalledTimes(1);
  });
  it('handles empty, blocked and malformed responses honestly', async () => {
    const empty = vi.fn(async () => json({ candidates: [] }));
    expect(await callGemini('A ATHENA', 'prompt', msg, undefined, opts(empty as never)))
      .toMatchObject({ ok: false, code: 'empty' });
    const blockedPrompt = vi.fn(async () => json({ promptFeedback: { blockReason: 'SAFETY' } }));
    expect(await callGemini('A ATHENA', 'prompt', msg, undefined, opts(blockedPrompt as never)))
      .toMatchObject({ ok: false, code: 'blocked' });
    const blockedCandidate = vi.fn(async () => json({ candidates: [{ finishReason: 'SAFETY', content: { parts: [] } }] }));
    expect(await callGemini('A ATHENA', 'prompt', msg, undefined, opts(blockedCandidate as never)))
      .toMatchObject({ ok: false, code: 'blocked' });
    const malformed = vi.fn(async () => new Response('not-json', { status: 200 }));
    expect(await callGemini('A ATHENA', 'prompt', msg, undefined, opts(malformed as never)))
      .toMatchObject({ ok: false, code: 'provider_unavailable' });
  });
  it('never logs key, prompt, messages or provider payload', async () => {
    const fetchFn = vi.fn(async () => new Response('payload-secreto', { status: 403 }));
    await callGemini('A ATHENA', 'prompt-secreto', [{ role: 'user', content: 'mensagem-secreta' }], undefined, opts(fetchFn as never));
    const logged = (console.error as ReturnType<typeof vi.fn>).mock.calls.flat().join(' ');
    expect(logged).not.toContain('test-key');
    expect(logged).not.toContain('prompt-secreto');
    expect(logged).not.toContain('mensagem-secreta');
    expect(logged).not.toContain('payload-secreto');
  });
});
