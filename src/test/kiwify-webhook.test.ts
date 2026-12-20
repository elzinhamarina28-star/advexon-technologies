import { createHmac, webcrypto } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { handleKiwify, parseKiwifyDate, parseProductMap, toBillingCommand, webhookSchema } from '../features/billing/kiwify';

vi.stubGlobal('crypto', webcrypto);

const productConfig = {
  products: {
    'product-start': 'start',
    'product-growth': 'growth',
    'product-pro': 'pro',
  },
};
const config = { token: 'local-test-only-not-a-provider-secret', products: JSON.stringify(productConfig) };

const base = {
  order_id: 'order-001',
  webhook_event_type: 'order_approved',
  order_status: 'paid',
  Customer: { email: 'OWNER@EXAMPLE.COM' },
  Product: { product_id: 'product-growth' },
  subscription_id: 'sub-001',
  Subscription: {
    id: 'sub-001',
    status: 'active',
    next_payment: '2099-11-01T12:00:00Z',
    customer_access: {
      has_access: true,
      active_period: true,
      access_until: '2099-11-01T12:00:00Z',
    },
    plan: { id: 'subscription-plan-growth', name: 'GROWTH', frequency: 'monthly', qty_charges: 0 },
  },
};

// Kiwify sends its HMAC-SHA1 digest as ?signature=..., not as a JSON token field.
const sign = (body: string, secret = config.token) =>
  createHmac('sha1', secret).update(body, 'utf8').digest('hex');

const requestText = (rawBody: string, signature = sign(rawBody)) =>
  new Request(`http://localhost/api/public/webhooks/kiwify?signature=${signature}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: rawBody,
  });

const request = (body: unknown, signature?: string) => {
  const rawBody = JSON.stringify(body);
  return requestText(rawBody, signature ?? sign(rawBody));
};

describe('Kiwify segura', () => {
  it('não acessa banco sem configuração', async () => {
    const process = vi.fn();
    expect((await handleKiwify(request(base), {}, process)).status).toBe(503);
    expect(process).not.toHaveBeenCalled();
  });

  it('rejeita assinatura ausente ou inválida antes de acessar o banco', async () => {
    const process = vi.fn();
    const missing = new Request('http://localhost/api/public/webhooks/kiwify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(base),
    });
    expect((await handleKiwify(missing, config, process)).status).toBe(401);
    expect((await handleKiwify(request(base, '0'.repeat(40)), config, process)).status).toBe(401);
    expect(process).not.toHaveBeenCalled();
  });

  it('aceita evento documentado sem token no corpo e mapeia o produto correto', async () => {
    const process = vi.fn().mockResolvedValue(undefined);
    expect((await handleKiwify(request(base), config, process)).status).toBe(200);
    expect(process).toHaveBeenCalledWith(expect.objectContaining({
      order_id: 'order-001',
      event_type: 'order_approved',
      email: 'owner@example.com',
      product_id: 'product-growth',
      plan_id: 'growth',
      subscription_id: 'sub-001',
      status: 'active',
      period_end: '2099-11-01T12:00:00.000Z',
    }));
    expect(process.mock.calls[0]?.[0]).not.toHaveProperty('token');
  });

  it('valida assinatura usando JSON normalizado quando o corpo contém espaços extras', async () => {
    const normalized = JSON.stringify(base);
    const pretty = JSON.stringify(base, null, 2);
    const process = vi.fn().mockResolvedValue(undefined);
    expect((await handleKiwify(requestText(pretty, sign(normalized)), config, process)).status).toBe(200);
    expect(process).toHaveBeenCalledOnce();
  });

  it('aceita assinatura calculada sobre os bytes exatos do corpo', async () => {
    const pretty = JSON.stringify(base, null, 2);
    const process = vi.fn().mockResolvedValue(undefined);
    expect((await handleKiwify(requestText(pretty, sign(pretty)), config, process)).status).toBe(200);
    expect(process).toHaveBeenCalledOnce();
  });

  it.each([
    ['start', 'product-start'],
    ['growth', 'product-growth'],
    ['pro', 'product-pro'],
  ] as const)('distingue o plano %s pelo ID do produto', (expectedPlan, productId) => {
    const value = webhookSchema.parse({ ...base, Product: { product_id: productId } });
    expect(toBillingCommand(value, parseProductMap(config.products))?.plan_id).toBe(expectedPlan);
  });

  it('não exige o ID interno de plano da assinatura quando o produto identifica o plano ADVEXON', () => {
    const value = webhookSchema.parse({
      ...base,
      Subscription: { ...base.Subscription, plan: { name: 'Mensal', frequency: 'monthly', qty_charges: 0 } },
    });
    expect(toBillingCommand(value, parseProductMap(config.products))?.plan_id).toBe('growth');
  });

  it('rejeita produto sem mapeamento', async () => {
    const process = vi.fn();
    expect((await handleKiwify(request({
      ...base, Product: { product_id: 'unknown-product' },
    }), config, process)).status).toBe(422);
    expect(process).not.toHaveBeenCalled();
  });

  it.each([
    ['waiting_payment', 'pending'], ['refused', 'pending'], ['refunded', 'refunded'], ['chargedback', 'refunded'],
  ])('compra aprovada com status %s não ativa: registra %s', async (order_status, status) => {
    const process = vi.fn().mockResolvedValue({});
    expect((await handleKiwify(request({ ...base, order_status }), config, process)).status).toBe(200);
    expect(process).toHaveBeenCalledWith(expect.objectContaining({ status }));
  });

  it('rejeita aprovação com status de pedido desconhecido', async () => {
    const process = vi.fn();
    expect((await handleKiwify(request({ ...base, order_status: 'mystery' }), config, process)).status).toBe(422);
    expect(process).not.toHaveBeenCalled();
  });

  it('compra paga sem vigência utilizável vira pendência registrada, sem acesso infinito', async () => {
    for (const access_until of ['2020-01-01T12:00:00Z', 'data-invalida', undefined]) {
      const body = {
        ...base,
        Subscription: {
          ...base.Subscription,
          customer_access: { has_access: true, active_period: true, access_until },
          next_payment: undefined,
          next_payment_date: undefined,
        },
      };
      const process = vi.fn().mockResolvedValue({});
      expect((await handleKiwify(request(body), config, process)).status).toBe(200);
      expect(process).toHaveBeenCalledWith(expect.objectContaining({
        status: 'pending', pending_reason: 'missing_period',
      }));
    }
  });

  it('aceita data ISO sem fuso como America/Sao_Paulo e ativa', async () => {
    const body = {
      ...base,
      Subscription: {
        ...base.Subscription,
        customer_access: { has_access: true, active_period: true, access_until: '2099-11-01 12:00:00' },
        next_payment: undefined,
        next_payment_date: undefined,
      },
    };
    const process = vi.fn().mockResolvedValue({});
    expect((await handleKiwify(request(body), config, process)).status).toBe(200);
    expect(process).toHaveBeenCalledWith(expect.objectContaining({
      status: 'active', period_end: '2099-11-01T15:00:00.000Z',
    }));
  });

  it('não libera quando o provedor diz explicitamente que o cliente não tem acesso', async () => {
    const process = vi.fn();
    expect((await handleKiwify(request({
      ...base,
      Subscription: {
        ...base.Subscription,
        customer_access: { ...base.Subscription.customer_access, has_access: false },
      },
    }), config, process)).status).toBe(422);
    expect(process).not.toHaveBeenCalled();
  });

  it('não aceita token no corpo como substituto da assinatura', async () => {
    const body = { ...base, token: config.token };
    const process = vi.fn();
    expect((await handleKiwify(request(body, '0'.repeat(40)), config, process)).status).toBe(401);
    expect(process).not.toHaveBeenCalled();
  });

  it.each([
    ['compra_reembolsada', 'refunded'], ['order_refunded', 'refunded'], ['chargeback', 'refunded'],
    ['subscription_canceled', 'canceled'], ['subscription_late', 'past_due'],
    ['subscription_renewed', 'active'], ['pix_gerado', 'pending'],
  ])('mapeia evento %s para %s', (webhook_event_type, status) => {
    const event = webhook_event_type === 'subscription_renewed' ? base : { ...base, webhook_event_type };
    expect(toBillingCommand(
      webhookSchema.parse({ ...event, webhook_event_type }),
      parseProductMap(config.products),
    )?.status).toBe(status);
  });

  it('trata assinatura cancelada por reembolso como reembolso, não cancelamento comum', () => {
    const command = toBillingCommand(
      webhookSchema.parse({ ...base, webhook_event_type: 'subscription_canceled', order_status: 'refunded' }),
      parseProductMap(config.products),
    );
    expect(command?.status).toBe('refunded');
  });

  it('ignora eventos desconhecidos sem escrever', async () => {
    const process = vi.fn();
    expect((await handleKiwify(request({ ...base, webhook_event_type: 'unknown' }), config, process)).status).toBe(200);
    expect(process).not.toHaveBeenCalled();
  });

  it('falha sem confirmar recebimento se a transação falha, permitindo retry', async () => {
    expect((await handleKiwify(request(base), config, vi.fn().mockRejectedValue(new Error('private')))).status).toBe(503);
  });

  it('limita o corpo real da requisição', async () => {
    expect((await handleKiwify(request({ ...base, extra: 'x'.repeat(65536) }), config, vi.fn())).status).toBe(413);
  });

  it('rejeita JSON malformado e e-mail inválido', async () => {
    expect((await handleKiwify(requestText('{bad-json', sign('{bad-json')), config, vi.fn())).status).toBe(400);
    expect((await handleKiwify(request({ ...base, Customer: { email: 'invalid' } }), config, vi.fn())).status).toBe(400);
  });

  it('exige os três planos no mapeamento de configuração', () => {
    expect(() => parseProductMap(JSON.stringify({
      products: { 'only-growth': 'growth' },
    }))).toThrow();
  });
});

describe('Kiwify datas de vigência', () => {
  it.each([
    ['2099-11-01T12:00:00Z', '2099-11-01T12:00:00.000Z'],
    ['2099-11-01T12:00:00-03:00', '2099-11-01T15:00:00.000Z'],
    ['2099-11-01T12:00:00-0300', '2099-11-01T15:00:00.000Z'],
    ['2099-11-01T12:00:00', '2099-11-01T15:00:00.000Z'],
    ['2099-11-01 12:00', '2099-11-01T15:00:00.000Z'],
    ['2099-11-01', '2099-11-02T02:59:59.000Z'],
    ['01/11/2099', '2099-11-02T02:59:59.000Z'],
    ['01/11/2099 12:00:00', '2099-11-01T15:00:00.000Z'],
    ['01-11-2099 12:00', '2099-11-01T15:00:00.000Z'],
  ])('interpreta %s como %s', (raw, expected) => {
    expect(parseKiwifyDate(raw)).toBe(expected);
  });

  it.each(['31/02/2099', '2099-02-31', '2099-13-01T12:00:00Z', 'amanhã', '2099/11/01', '', '2099-11-01T25:00:00Z'])(
    'rejeita data inválida %s sem inventar período', raw => {
      expect(parseKiwifyDate(raw)).toBeNull();
    });

  it('usa next_payment quando access_until está vazio ou inválido', () => {
    const value = webhookSchema.parse({
      ...base,
      Subscription: {
        ...base.Subscription,
        customer_access: { has_access: true, access_until: 'inválida' },
        next_payment: '01/12/2099 10:00',
      },
    });
    expect(toBillingCommand(value, parseProductMap(config.products))?.period_end)
      .toBe('2099-12-01T13:00:00.000Z');
  });
});

describe('Kiwify configuração e transporte', () => {
  it('recusa sem token ou sem mapa, mesmo com o outro presente', async () => {
    for (const partial of [{ token: config.token }, { products: config.products }, { token: '', products: config.products }]) {
      const process = vi.fn();
      expect((await handleKiwify(request(base), partial, process)).status).toBe(503);
      expect(process).not.toHaveBeenCalled();
    }
  });

  it('recusa mapa incompleto ou inválido sem processar', async () => {
    for (const products of ['não-json', JSON.stringify({ products: { a: 'start' } })]) {
      const process = vi.fn();
      expect((await handleKiwify(request(base), { token: config.token, products }, process)).status).toBe(503);
      expect(process).not.toHaveBeenCalled();
    }
  });

  it('exige content-type JSON', async () => {
    const rawBody = JSON.stringify(base);
    const wrong = new Request(`http://localhost/api/public/webhooks/kiwify?signature=${sign(rawBody)}`, {
      method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: rawBody,
    });
    const process = vi.fn();
    expect((await handleKiwify(wrong, config, process)).status).toBe(415);
    expect(process).not.toHaveBeenCalled();
  });

  it('aceita content-type JSON com charset e assinatura em maiúsculas', async () => {
    const rawBody = JSON.stringify(base);
    const req = new Request(`http://localhost/api/public/webhooks/kiwify?signature=${sign(rawBody).toUpperCase()}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: rawBody,
    });
    const process = vi.fn().mockResolvedValue({});
    expect((await handleKiwify(req, config, process)).status).toBe(200);
    expect(process).toHaveBeenCalledOnce();
  });

  it('comprador sem conta: pede reentrega (503) sem confirmar ativação', async () => {
    const process = vi.fn().mockResolvedValue({ pending_association: true, recorded: true });
    const response = await handleKiwify(request(base), config, process);
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain('owner@example.com');
  });

  it('evento pendente sem conta não pede reentrega', async () => {
    const process = vi.fn().mockResolvedValue({ pending_association: true, recorded: true });
    expect((await handleKiwify(request({ ...base, webhook_event_type: 'pix_gerado', order_status: 'waiting_payment' }), config, process)).status).toBe(200);
  });

  it.each([
    ['boleto_gerado', 'pending'], ['compra_recusada', 'pending'], ['compra_aprovada', 'active'],
  ])('mapeia evento %s para %s sem conceder acesso indevido', (webhook_event_type, status) => {
    const command = toBillingCommand(
      webhookSchema.parse({ ...base, webhook_event_type }),
      parseProductMap(config.products),
    );
    expect(command?.status).toBe(status);
  });

  it('aceita IDs numéricos e campos nulos opcionais do payload', () => {
    const value = webhookSchema.parse({
      ...base, order_id: 12345, subscription_id: null,
      Subscription: { id: 678, status: 'qualquer', next_payment: null, customer_access: null },
    });
    const command = toBillingCommand(value, parseProductMap(config.products));
    expect(command?.order_id).toBe('12345');
    expect(command?.subscription_id).toBe('678');
    expect(command?.status).toBe('pending');
    expect(command?.pending_reason).toBe('missing_period');
  });
});
