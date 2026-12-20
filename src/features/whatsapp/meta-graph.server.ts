// Meta Graph API client for the official WhatsApp channel (server-only).
// Every call is behind configured credentials; errors are classified in PT-BR
// and never include tokens, the app secret or raw Meta payloads.
import { tokenEncryptionConfigured } from './token-crypto.server';

export type MetaConfig = {
  appId: string | null;
  appSecret: string | null;
  verifyToken: string | null;
  graphVersion: string;
  encryptionConfigured: boolean;
  /** Public Embedded Signup identifiers (safe for the browser). */
  publicAppId: string | null;
  embeddedSignupConfigId: string | null;
};

export function metaConfig(env: Record<string, string | undefined> = process.env): MetaConfig {
  const clean = (v: string | undefined) => v?.trim() || null;
  const version = clean(env['META_GRAPH_API_VERSION']) ?? clean(env['VITE_META_GRAPH_API_VERSION']) ?? 'v23.0';
  return {
    appId: clean(env['META_APP_ID']) ?? clean(env['VITE_META_APP_ID']),
    appSecret: clean(env['META_APP_SECRET']),
    verifyToken: clean(env['WHATSAPP_VERIFY_TOKEN']),
    graphVersion: /^v\d+\.\d+$/.test(version) ? version : 'v23.0',
    encryptionConfigured: tokenEncryptionConfigured(env),
    publicAppId: clean(env['VITE_META_APP_ID']),
    embeddedSignupConfigId: clean(env['VITE_WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID']),
  };
}

/** Embedded Signup can only start when every server + public piece exists. */
export function embeddedSignupConfigured(cfg: MetaConfig): boolean {
  return !!(cfg.appId && cfg.appSecret && cfg.encryptionConfigured && cfg.publicAppId && cfg.embeddedSignupConfigId);
}

export type MetaErrorKind = 'auth' | 'permission' | 'window' | 'rate_limit' | 'invalid' | 'provider' | 'network';
export class MetaGraphError extends Error {
  readonly kind: MetaErrorKind;
  readonly code: number | null;
  readonly retryable: boolean;
  constructor(kind: MetaErrorKind, message: string, code: number | null = null) {
    super(message);
    this.name = 'MetaGraphError';
    this.kind = kind;
    this.code = code;
    this.retryable = kind === 'rate_limit' || kind === 'provider' || kind === 'network';
  }
  /** Sanitized one-line summary safe to store on the channel/message row. */
  summary(): string {
    return (this.code ? `Meta ${this.code}: ${this.message}` : this.message).slice(0, 500);
  }
}

function classify(status: number, code: number | null): MetaGraphError {
  if (code === 131047 || code === 131051) return new MetaGraphError('window', 'Fora da janela de 24 horas: só é possível enviar modelo de mensagem aprovado.', code);
  if (status === 401 || code === 190 || code === 102) return new MetaGraphError('auth', 'Token da Meta inválido ou expirado. Reconecte o WhatsApp.', code);
  if (status === 403 || code === 10 || code === 200 || code === 299) return new MetaGraphError('permission', 'A Meta não autorizou esta operação para o app ou para o número (permissão/aprovação pendente).', code);
  if (status === 429 || code === 4 || code === 80007 || code === 130429 || code === 131056) return new MetaGraphError('rate_limit', 'Limite de envio da Meta atingido no momento. Tente novamente depois.', code);
  if (status >= 500) return new MetaGraphError('provider', 'A Meta está indisponível no momento. Tente novamente depois.', code);
  return new MetaGraphError('invalid', 'A Meta recusou a solicitação. Confira os dados do número e tente novamente.', code);
}

export type GraphDeps = { fetchFn?: typeof fetch; timeoutMs?: number };

async function graph(
  cfg: MetaConfig, path: string,
  init: { method?: string; token?: string; body?: unknown; query?: Record<string, string> },
  deps: GraphDeps = {},
): Promise<Record<string, unknown>> {
  const fetchFn = deps.fetchFn ?? fetch;
  const url = new URL(`https://graph.facebook.com/${cfg.graphVersion}/${path.replace(/^\//, '')}`);
  for (const [k, v] of Object.entries(init.query ?? {})) url.searchParams.set(k, v);
  let response: Response;
  try {
    response = await fetchFn(url.toString(), {
      method: init.method ?? 'GET',
      headers: {
        ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
        ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      signal: AbortSignal.timeout(deps.timeoutMs ?? 15000),
    });
  } catch {
    throw new MetaGraphError('network', 'Não foi possível falar com a Meta agora. Tente novamente depois.');
  }
  let data: Record<string, unknown> = {};
  try { data = (await response.json()) as Record<string, unknown>; } catch { /* classified below */ }
  if (!response.ok || data['error']) {
    const err = (data['error'] ?? {}) as { code?: unknown };
    throw classify(response.status, typeof err.code === 'number' ? err.code : null);
  }
  return data;
}

const str = (v: unknown) => (typeof v === 'string' && v ? v : null);

export type ExchangedToken = { accessToken: string; expiresAt: string | null };

/** Exchanges the short-lived Embedded Signup code for the business token. */
export async function exchangeEmbeddedSignupCode(cfg: MetaConfig, code: string, deps: GraphDeps = {}): Promise<ExchangedToken> {
  if (!cfg.appId || !cfg.appSecret) throw new MetaGraphError('auth', 'Conexão com a Meta ainda não configurada no servidor.');
  const data = await graph(cfg, 'oauth/access_token', {
    query: { client_id: cfg.appId, client_secret: cfg.appSecret, code },
  }, deps);
  const accessToken = str(data['access_token']);
  if (!accessToken) throw new MetaGraphError('invalid', 'A Meta não retornou o token da conexão. Tente conectar novamente.');
  const expiresIn = typeof data['expires_in'] === 'number' ? data['expires_in'] : null;
  return { accessToken, expiresAt: expiresIn ? new Date(Date.now() + expiresIn * 1000).toISOString() : null };
}

export type TokenInspection = { valid: boolean; appId: string | null; scopes: string[]; expiresAt: string | null };

/** Validates the exchanged token belongs to this app and carries WhatsApp scopes. */
export async function inspectToken(cfg: MetaConfig, accessToken: string, deps: GraphDeps = {}): Promise<TokenInspection> {
  if (!cfg.appId || !cfg.appSecret) throw new MetaGraphError('auth', 'Conexão com a Meta ainda não configurada no servidor.');
  const data = await graph(cfg, 'debug_token', {
    query: { input_token: accessToken, access_token: `${cfg.appId}|${cfg.appSecret}` },
  }, deps);
  const d = (data['data'] ?? {}) as Record<string, unknown>;
  const scopes = Array.isArray(d['scopes']) ? d['scopes'].filter((s): s is string => typeof s === 'string') : [];
  const granular = Array.isArray(d['granular_scopes']) ? d['granular_scopes'] : [];
  for (const g of granular) {
    const scope = (g as { scope?: unknown })?.scope;
    if (typeof scope === 'string' && !scopes.includes(scope)) scopes.push(scope);
  }
  const expiresAt = typeof d['expires_at'] === 'number' && d['expires_at'] > 0
    ? new Date(d['expires_at'] * 1000).toISOString() : null;
  return { valid: d['is_valid'] === true, appId: str(d['app_id']), scopes, expiresAt };
}

export type PhoneInfo = { id: string; displayPhone: string | null; verifiedName: string | null; status: string | null; codeVerificationStatus: string | null };

export async function getPhoneNumber(cfg: MetaConfig, token: string, phoneNumberId: string, deps: GraphDeps = {}): Promise<PhoneInfo> {
  const data = await graph(cfg, phoneNumberId, {
    token,
    query: { fields: 'id,display_phone_number,verified_name,status,code_verification_status' },
  }, deps);
  return {
    id: str(data['id']) ?? phoneNumberId,
    displayPhone: str(data['display_phone_number']),
    verifiedName: str(data['verified_name']),
    status: str(data['status']),
    codeVerificationStatus: str(data['code_verification_status']),
  };
}

/** Confirms the phone number actually belongs to the informed WABA. */
export async function wabaOwnsPhone(cfg: MetaConfig, token: string, wabaId: string, phoneNumberId: string, deps: GraphDeps = {}): Promise<boolean> {
  const data = await graph(cfg, `${wabaId}/phone_numbers`, { token, query: { fields: 'id', limit: '100' } }, deps);
  const list = Array.isArray(data['data']) ? data['data'] : [];
  return list.some(item => (item as { id?: unknown })?.id === phoneNumberId);
}

/** Subscribes this app to the WABA webhooks (messages + statuses). */
export async function subscribeWabaWebhooks(cfg: MetaConfig, token: string, wabaId: string, deps: GraphDeps = {}): Promise<void> {
  const data = await graph(cfg, `${wabaId}/subscribed_apps`, { method: 'POST', token, body: {} }, deps);
  if (data['success'] !== true) throw new MetaGraphError('invalid', 'A Meta não confirmou a inscrição do webhook. Tente conectar novamente.');
}

export async function unsubscribeWabaWebhooks(cfg: MetaConfig, token: string, wabaId: string, deps: GraphDeps = {}): Promise<void> {
  await graph(cfg, `${wabaId}/subscribed_apps`, { method: 'DELETE', token }, deps);
}

/** Registers the verified number for Cloud API use with the owner's 2-step PIN. */
export async function registerPhoneNumber(cfg: MetaConfig, token: string, phoneNumberId: string, pin: string, deps: GraphDeps = {}): Promise<void> {
  const data = await graph(cfg, `${phoneNumberId}/register`, {
    method: 'POST', token, body: { messaging_product: 'whatsapp', pin },
  }, deps);
  if (data['success'] !== true) throw new MetaGraphError('invalid', 'A Meta não confirmou o registro do número. Confira o PIN e tente novamente.');
}

export type SentMessage = { providerMessageId: string };

function sentId(data: Record<string, unknown>): string {
  const messages = Array.isArray(data['messages']) ? data['messages'] : [];
  const id = (messages[0] as { id?: unknown } | undefined)?.id;
  if (typeof id !== 'string' || !id) throw new MetaGraphError('provider', 'A Meta aceitou o envio sem retornar o identificador da mensagem.');
  return id;
}

/** Free-form text: only inside the 24h customer-service window. */
export async function sendTextMessage(
  cfg: MetaConfig, token: string, phoneNumberId: string, toWaId: string, body: string, deps: GraphDeps = {},
): Promise<SentMessage> {
  const data = await graph(cfg, `${phoneNumberId}/messages`, {
    method: 'POST', token,
    body: {
      messaging_product: 'whatsapp', recipient_type: 'individual',
      to: toWaId, type: 'text', text: { preview_url: false, body: body.slice(0, 4096) },
    },
  }, deps);
  return { providerMessageId: sentId(data) };
}

/** Approved template: the only way to write outside the 24h window. */
export async function sendTemplateMessage(
  cfg: MetaConfig, token: string, phoneNumberId: string, toWaId: string,
  template: { name: string; language: string }, deps: GraphDeps = {},
): Promise<SentMessage> {
  const data = await graph(cfg, `${phoneNumberId}/messages`, {
    method: 'POST', token,
    body: {
      messaging_product: 'whatsapp', recipient_type: 'individual',
      to: toWaId, type: 'template',
      template: { name: template.name, language: { code: template.language } },
    },
  }, deps);
  return { providerMessageId: sentId(data) };
}
