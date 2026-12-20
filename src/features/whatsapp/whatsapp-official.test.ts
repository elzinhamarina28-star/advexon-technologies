import { describe, expect, it, vi } from 'vitest';
import { createHmac, randomBytes } from 'node:crypto';
import { channelRow, fakeWhatsAppDb, type Row } from '@/test/whatsapp-fake';
import { parseEmbeddedSignupSession } from './attendant-rules';
import { completeConnectionCore, connectionStatusCore, disconnectConnectionCore } from './embedded-signup.server';
import { embeddedSignupConfigured, metaConfig, MetaGraphError } from './meta-graph.server';
import { deliverOfficialReply, withinServiceWindow, type OfficialChannel } from './sender.server';
import { decryptToken, encryptToken } from './token-crypto.server';
import { parseWhatsAppPayload } from './whatsapp-payload';
import { receiveWhatsAppWebhook, verifyWhatsAppChallenge } from './whatsapp-webhook.server';

const ENC_KEY = randomBytes(32).toString('base64');
const ENV = {
  META_APP_SECRET: 'app-secret-test',
  WHATSAPP_VERIFY_TOKEN: 'verify-token-test',
  META_APP_ID: '1234567890',
  VITE_META_APP_ID: '1234567890',
  VITE_WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID: '9876543210',
  INTEGRATION_TOKEN_ENCRYPTION_KEY: ENC_KEY,
};
const nowSec = () => Math.floor(Date.now() / 1000);

function payload(messages: unknown[], extra: Record<string, unknown> = {}, phoneNumberId = '111222333') {
  return {
    object: 'whatsapp_business_account',
    entry: [{ id: '999888777', changes: [{ field: 'messages', value: {
      messaging_product: 'whatsapp',
      metadata: { display_phone_number: '5517999990000', phone_number_id: phoneNumberId },
      contacts: [{ wa_id: '5511988887777', profile: { name: 'Cliente Teste' } }],
      messages, ...extra,
    } }] }],
  };
}
const textMsg = (body: string, id = 'wamid.1') => ({
  from: '5511988887777', id, timestamp: String(nowSec()), type: 'text', text: { body },
});
function signedRequest(body: unknown, secret = ENV.META_APP_SECRET) {
  const raw = JSON.stringify(body);
  const signature = 'sha256=' + createHmac('sha256', secret).update(raw, 'utf8').digest('hex');
  return new Request('https://advexon.tech/api/public/webhooks/whatsapp', {
    method: 'POST', body: raw,
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature },
  });
}
function setupDb(extra: { channel?: Row; access?: boolean } = {}) {
  return fakeWhatsAppDb({
    seed: {
      companies: [{ id: 'co-a', name: 'Empresa A' }, { id: 'co-b', name: 'Empresa B' }],
      wa_channels: [channelRow('co-a', extra.channel), channelRow('co-b', {
        phone_number_id: '444555666', waba_id: '111000999', business_hours: 'horário secreto B',
      })],
    },
    rpc: fn => fn === 'company_whatsapp_access'
      ? { data: { allowed: extra.access ?? true, owner_user_id: 'owner-a' }, error: null }
      : { data: null, error: { code: '42883' } },
  });
}
const deliverOk = () => vi.fn(async (db, args) => {
  const tables = (db as unknown as { __tables?: never });
  void tables;
  return { state: 'enviado' as const, notice: 'ok', retryable: false, _args: args };
});

describe('webhook verification (GET)', () => {
  const url = (token: string) =>
    new Request(`https://advexon.tech/api/public/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${token}&hub.challenge=abc123`);
  it('echoes the challenge only with the exact token', async () => {
    const ok = verifyWhatsAppChallenge(url(ENV.WHATSAPP_VERIFY_TOKEN), ENV.WHATSAPP_VERIFY_TOKEN);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe('abc123');
    expect(verifyWhatsAppChallenge(url('wrong'), ENV.WHATSAPP_VERIFY_TOKEN).status).toBe(403);
    expect(verifyWhatsAppChallenge(url(ENV.WHATSAPP_VERIFY_TOKEN), undefined).status).toBe(503);
  });
});

describe('payload parser', () => {
  it('parses text, media, reaction, statuses, echoes and ignores unknown fields', () => {
    const events = parseWhatsAppPayload({
      object: 'whatsapp_business_account',
      entry: [{ id: '999888777', changes: [
        { field: 'messages', value: {
          metadata: { phone_number_id: '111222333' },
          contacts: [{ wa_id: '5511988887777', profile: { name: 'Cliente' } }],
          messages: [
            textMsg('Olá'),
            { from: '5511988887777', id: 'wamid.2', timestamp: String(nowSec()), type: 'image', image: { caption: 'foto do produto' } },
            { from: '5511988887777', id: 'wamid.3', timestamp: String(nowSec()), type: 'reaction', reaction: { emoji: '👍', message_id: 'wamid.1' } },
            { from: '5511988887777', id: 'wamid.4', timestamp: String(nowSec()), type: 'future_type' },
          ],
          statuses: [
            { id: 'wamid.out', status: 'read', timestamp: String(nowSec()), recipient_id: '5511988887777' },
            { id: 'wamid.bad', status: 'failed', timestamp: String(nowSec()), errors: [{ code: 131047, title: 'Re-engagement message' }] },
          ],
        } },
        { field: 'smb_message_echoes', value: {
          metadata: { phone_number_id: '111222333' },
          message_echoes: [{ to: '5511988887777', id: 'wamid.echo', timestamp: String(nowSec()), type: 'text', text: { body: 'resposta pelo app' } }],
        } },
        { field: 'message_template_status_update', value: { metadata: { phone_number_id: '111222333' } } },
      ] }],
    });
    expect(events.map(e => e.kind)).toEqual(['message', 'message', 'message', 'message', 'status', 'status', 'echo']);
    const msgs = events.filter(e => e.kind === 'message');
    expect(msgs[0]).toMatchObject({ body: 'Olá', textLike: true, contactName: 'Cliente' });
    expect(msgs[1]).toMatchObject({ body: '[Imagem recebida: foto do produto]', textLike: false });
    expect(msgs[3]!.body).toContain('future_type');
    expect(events[5]).toMatchObject({ status: 'falhou', errorSummary: expect.stringContaining('131047') });
  });
  it('never throws on garbage', () => {
    expect(parseWhatsAppPayload(null)).toEqual([]);
    expect(parseWhatsAppPayload({ object: 'page', entry: [] })).toEqual([]);
    expect(parseWhatsAppPayload({ object: 'whatsapp_business_account', entry: [{ changes: 'x' }] })).toEqual([]);
  });
});

describe('official webhook POST', () => {
  it('refuses without secret, with bad signature and with oversized body', async () => {
    const { client } = setupDb();
    expect((await receiveWhatsAppWebhook(signedRequest(payload([textMsg('oi')])), { env: {}, db: client })).status).toBe(503);
    expect((await receiveWhatsAppWebhook(signedRequest(payload([textMsg('oi')]), 'other-secret'), { env: ENV, db: client })).status).toBe(401);
    const big = signedRequest(payload([textMsg('x'.repeat(600 * 1024))]));
    expect((await receiveWhatsAppWebhook(big, { env: ENV, db: client })).status).toBe(413);
  });

  it('registers, answers locally and delivers once; redelivery does not duplicate', async () => {
    const { client, tables } = setupDb();
    const deliver = vi.fn(async () => ({ state: 'enviado' as const, notice: 'ok', retryable: false }));
    const deps = { env: ENV, db: client, deliver: deliver as never, attendant: { aiConfigured: () => false, askAi: vi.fn() } };
    const res = await receiveWhatsAppWebhook(signedRequest(payload([textMsg('Qual o horário?')])), deps);
    expect(res.status).toBe(200);
    expect(tables['wa_contacts']).toHaveLength(1);
    expect(tables['wa_messages']!.map(m => [m['direction'], m['sender']])).toEqual([['in', 'contact'], ['out', 'ai']]);
    expect(String(tables['wa_messages']![1]!['body'])).toContain('9h às 18h');
    expect(tables['wa_messages']![0]!['company_id']).toBe('co-a');
    expect(deliver).toHaveBeenCalledTimes(1);

    // Simulate the stored reply as already sent, then redeliver the event.
    tables['wa_messages']![1]!['delivery_status'] = 'enviado';
    tables['wa_messages']![1]!['provider_message_id'] = 'wamid.out';
    const again = await receiveWhatsAppWebhook(signedRequest(payload([textMsg('Qual o horário?')])), deps);
    expect(again.status).toBe(200);
    expect(tables['wa_messages']).toHaveLength(2);
    expect(deliver).toHaveBeenCalledTimes(1);
  });

  it('ignores unknown and inactive numbers without leaking or registering', async () => {
    const unknown = setupDb();
    const res = await receiveWhatsAppWebhook(
      signedRequest(payload([textMsg('oi')], {}, '000111222')),
      { env: ENV, db: unknown.client, attendant: { aiConfigured: () => false } });
    expect(res.status).toBe(200);
    expect(unknown.tables['wa_messages']).toHaveLength(0);

    const inactive = setupDb({ channel: { status: 'desconectado' } });
    await receiveWhatsAppWebhook(signedRequest(payload([textMsg('oi')])),
      { env: ENV, db: inactive.client, attendant: { aiConfigured: () => false } });
    expect(inactive.tables['wa_messages']).toHaveLength(0);
  });

  it('without an eligible plan (START/no subscription) registers but never answers', async () => {
    const { client, tables } = setupDb({ access: false });
    const deliver = vi.fn();
    const askAi = vi.fn();
    const res = await receiveWhatsAppWebhook(signedRequest(payload([textMsg('Qual o horário?')])),
      { env: ENV, db: client, deliver: deliver as never, attendant: { aiConfigured: () => true, askAi } });
    expect(res.status).toBe(200);
    expect(tables['wa_messages']).toHaveLength(1);
    expect(deliver).not.toHaveBeenCalled();
    expect(askAi).not.toHaveBeenCalled();
  });

  it('non-text messages are registered for the team without automatic reply', async () => {
    const { client, tables } = setupDb();
    const deliver = vi.fn();
    await receiveWhatsAppWebhook(signedRequest(payload([
      { from: '5511988887777', id: 'wamid.img', timestamp: String(nowSec()), type: 'image', image: {} },
    ])), { env: ENV, db: client, deliver: deliver as never, attendant: { aiConfigured: () => true, askAi: vi.fn() } });
    expect(tables['wa_messages']).toHaveLength(1);
    expect(String(tables['wa_messages']![0]!['body'])).toContain('Imagem recebida');
    expect(deliver).not.toHaveBeenCalled();
  });

  it('applies delivery statuses without regressing read -> delivered', async () => {
    const { client, tables } = setupDb();
    tables['wa_messages']!.push({
      id: 'out-1', company_id: 'co-a', conversation_id: 'conv-1', direction: 'out', sender: 'ai',
      body: 'resposta', external_id: 'ai:in-1', provider_message_id: 'wamid.out', delivery_status: 'enviado',
    });
    const statusPayload = (status: string) => payload([], {
      statuses: [{ id: 'wamid.out', status, timestamp: String(nowSec()), recipient_id: '5511988887777' }],
    });
    await receiveWhatsAppWebhook(signedRequest(statusPayload('read')), { env: ENV, db: client });
    expect(tables['wa_messages']![0]!['delivery_status']).toBe('lido');
    await receiveWhatsAppWebhook(signedRequest(statusPayload('delivered')), { env: ENV, db: client });
    expect(tables['wa_messages']![0]!['delivery_status']).toBe('lido');
  });

  it('handoff pauses the AI and still delivers the handoff reply', async () => {
    const { client, tables } = setupDb();
    const deliver = vi.fn(async () => ({ state: 'enviado' as const, notice: 'ok', retryable: false }));
    await receiveWhatsAppWebhook(signedRequest(payload([textMsg('Quero falar com um atendente')])),
      { env: ENV, db: client, deliver: deliver as never, attendant: { aiConfigured: () => true, askAi: vi.fn() } });
    expect(tables['wa_conversations']![0]!['ai_paused']).toBe(true);
    expect(deliver).toHaveBeenCalledTimes(1);
  });
});

describe('official sender', () => {
  const channel = (extra: Partial<OfficialChannel> = {}): OfficialChannel => ({
    company_id: 'co-a', status: 'ativo', phone_number_id: '111222333', waba_id: '999888777',
    access_token_ciphertext: encryptToken('token-cliente', ENV), ...extra,
  });
  function seedSender(lastInboundAt: string | null) {
    return fakeWhatsAppDb({ seed: {
      wa_conversations: [{ id: 'conv-1', company_id: 'co-a', contact_id: 'c1', ai_paused: false, last_inbound_at: lastInboundAt }],
      wa_messages: [{ id: 'out-1', company_id: 'co-a', conversation_id: 'conv-1', direction: 'out', sender: 'ai', body: 'Olá!', external_id: 'ai:in-1', delivery_status: 'pendente', provider_message_id: null }],
    } });
  }
  const args = { conversationId: 'conv-1', messageId: 'out-1', toWaId: '5511988887777', body: 'Olá!' };

  it('sends inside the 24h window and records the provider id; second call is a no-op', async () => {
    const { client, tables } = seedSender(new Date().toISOString());
    const sendText = vi.fn(async () => ({ providerMessageId: 'wamid.out' }));
    const out = await deliverOfficialReply(client, { channel: channel(), ...args }, { env: ENV, sendText: sendText as never });
    expect(out.state).toBe('enviado');
    expect(tables['wa_messages']![0]).toMatchObject({ delivery_status: 'enviado', provider_message_id: 'wamid.out' });
    const again = await deliverOfficialReply(client, { channel: channel(), ...args }, { env: ENV, sendText: sendText as never });
    expect(again.state).toBe('ja_enviado');
    expect(sendText).toHaveBeenCalledTimes(1);
    expect(sendText.mock.calls[0]).toContain('token-cliente');
  });

  it('outside the window or without token it records sem_envio and never calls Meta', async () => {
    const old = seedSender(new Date(Date.now() - 25 * 3600 * 1000).toISOString());
    const sendText = vi.fn();
    const out = await deliverOfficialReply(old.client, { channel: channel(), ...args }, { env: ENV, sendText: sendText as never });
    expect(out.state).toBe('sem_envio');
    expect(out.notice).toContain('24 horas');
    expect(sendText).not.toHaveBeenCalled();

    const noToken = seedSender(new Date().toISOString());
    const out2 = await deliverOfficialReply(noToken.client,
      { channel: channel({ access_token_ciphertext: null }), ...args }, { env: ENV, sendText: sendText as never });
    expect(out2.state).toBe('sem_envio');
    expect(sendText).not.toHaveBeenCalled();
    expect(withinServiceWindow(null, new Date())).toBe(false);
  });

  it('classifies Meta errors without exposing the token', async () => {
    const { client, tables } = seedSender(new Date().toISOString());
    const sendText = vi.fn(async () => { throw new MetaGraphError('auth', 'Token da Meta inválido ou expirado. Reconecte o WhatsApp.', 190); });
    const out = await deliverOfficialReply(client, { channel: channel(), ...args }, { env: ENV, sendText: sendText as never });
    expect(out.state).toBe('falhou');
    expect(String(tables['wa_messages']![0]!['delivery_error'])).toContain('190');
    expect(JSON.stringify(tables)).not.toContain('token-cliente');
  });
});

describe('token crypto', () => {
  it('round-trips and rejects wrong key/tampering/missing key', () => {
    const stored = encryptToken('segredo-do-cliente', ENV);
    expect(stored).not.toContain('segredo');
    expect(decryptToken(stored, ENV)).toBe('segredo-do-cliente');
    expect(() => decryptToken(stored, { INTEGRATION_TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('base64') })).toThrow();
    expect(() => encryptToken('x', {})).toThrow();
    expect(() => encryptToken('x', { INTEGRATION_TOKEN_ENCRYPTION_KEY: 'curta' })).toThrow();
  });
});

describe('embedded signup', () => {
  const future = new Date(Date.now() + 86400000).toISOString();
  function memberDb(plan: string | null, role = 'owner') {
    return fakeWhatsAppDb({
      seed: {
        company_members: [{ company_id: 'co-a', user_id: 'owner-a', role }],
        wa_channels: [channelRow('co-a', { status: 'simulado', phone_number_id: null, waba_id: null, access_token_ciphertext: null })],
      },
      rpc: fn => fn === 'my_company_id'
        ? { data: 'co-a', error: null }
        : { data: { plan_id: plan, status: plan ? 'active' : 'inactive', current_period_end: plan ? future : null }, error: null },
    });
  }
  const input = { code: 'codigo-curto-meta', wabaId: '999888777', phoneNumberId: '111222333', pin: '123456' };
  const graphOk = {
    exchangeCode: vi.fn(async () => ({ accessToken: 'token-cliente', expiresAt: null })),
    inspect: vi.fn(async () => ({ valid: true, appId: ENV.META_APP_ID, scopes: ['whatsapp_business_messaging', 'whatsapp_business_management'], expiresAt: null })),
    ownsPhone: vi.fn(async () => true),
    phoneInfo: vi.fn(async () => ({ id: '111222333', displayPhone: '+55 17 99999-0000', verifiedName: 'Empresa A', status: 'CONNECTED', codeVerificationStatus: 'VERIFIED' })),
    subscribe: vi.fn(async () => undefined),
    register: vi.fn(async () => undefined),
    unsubscribe: vi.fn(async () => undefined),
  };

  it('reports not configured without env and refuses to connect', async () => {
    const member = memberDb('growth');
    const status = await connectionStatusCore(member.client, 'owner-a', { env: {} });
    expect(status.configured).toBe(false);
    expect(embeddedSignupConfigured(metaConfig({}))).toBe(false);
    await expect(completeConnectionCore(member.client, member.client, 'owner-a', input, { env: {}, ...graphOk }))
      .rejects.toThrow('em configuração');
  });

  it('only the owner on GROWTH/PRO can connect', async () => {
    const agent = memberDb('growth', 'agent');
    await expect(completeConnectionCore(agent.client, agent.client, 'owner-a', input, { env: ENV, ...graphOk }))
      .rejects.toThrow('proprietário');
    const start = memberDb('start');
    await expect(completeConnectionCore(start.client, start.client, 'owner-a', input, { env: ENV, ...graphOk }))
      .rejects.toThrow('GROWTH e PRO');
  });

  it('activates only after exchange/inspect/ownership/subscribe/register, storing ciphertext only', async () => {
    const member = memberDb('growth');
    const result = await completeConnectionCore(member.client, member.client, 'owner-a', input, { env: ENV, ...graphOk });
    expect(result.status).toBe('ativo');
    const row = member.tables['wa_channels']![0]!;
    expect(row).toMatchObject({ status: 'ativo', phone_number_id: '111222333', waba_id: '999888777' });
    expect(String(row['access_token_ciphertext'])).not.toContain('token-cliente');
    expect(decryptToken(String(row['access_token_ciphertext']), ENV)).toBe('token-cliente');
    expect(JSON.stringify(result)).not.toContain('token-cliente');
    expect(graphOk.subscribe).toHaveBeenCalled();
    expect(graphOk.register).toHaveBeenCalledWith(expect.anything(), 'token-cliente', '111222333', '123456', expect.anything());
  });

  it('Meta failure marks erro and never activates', async () => {
    const member = memberDb('pro');
    const failing = { ...graphOk, register: vi.fn(async () => { throw new MetaGraphError('invalid', 'PIN incorreto.', 133005); }) };
    await expect(completeConnectionCore(member.client, member.client, 'owner-a', input, { env: ENV, ...failing }))
      .rejects.toThrow('133005');
    expect(member.tables['wa_channels']![0]).toMatchObject({ status: 'erro' });
    expect(String(member.tables['wa_channels']![0]!['connection_error'])).toContain('133005');
  });

  it('disconnect unsubscribes and erases token/identifiers', async () => {
    const member = memberDb('growth');
    await completeConnectionCore(member.client, member.client, 'owner-a', input, { env: ENV, ...graphOk });
    const out = await disconnectConnectionCore(member.client, member.client, 'owner-a', { env: ENV, ...graphOk });
    expect(out.status).toBe('desconectado');
    expect(graphOk.unsubscribe).toHaveBeenCalled();
    expect(member.tables['wa_channels']![0]).toMatchObject({
      status: 'desconectado', phone_number_id: null, waba_id: null, access_token_ciphertext: null,
    });
  });

  it('parses session info (waba_id and messaging_account_ids) and ignores cancel', () => {
    expect(parseEmbeddedSignupSession({ type: 'WA_EMBEDDED_SIGNUP', event: 'FINISH', data: { waba_id: '999888777', phone_number_id: '111222333' } }))
      .toEqual({ wabaId: '999888777', phoneNumberId: '111222333' });
    expect(parseEmbeddedSignupSession({ type: 'WA_EMBEDDED_SIGNUP', event: 'FINISH', data: { messaging_account_ids: ['999888777'], phone_number_id: '111222333' } }))
      .toEqual({ wabaId: '999888777', phoneNumberId: '111222333' });
    expect(parseEmbeddedSignupSession({ type: 'WA_EMBEDDED_SIGNUP', event: 'CANCEL', data: {} })).toBeNull();
  });
});
