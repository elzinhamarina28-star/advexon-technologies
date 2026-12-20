/** Shared Gemini infrastructure (server-side only usage). The key never leaves the server. */
const GEMINI_KEY_NAMES = ['GEMINI_API_KEY'] as const;
/** Default model; override per environment with GEMINI_MODEL after confirming availability on the account. */
export const GEMINI_MODEL = 'gemini-3.7-flash';

const MAX_MESSAGES = 30;
const MAX_MESSAGE_CHARS = 2000;
const MAX_SYSTEM_CHARS = 16000;
const MAX_REPLY_CHARS = 4000;
const MAX_OUTPUT_TOKENS = 800;
const DEFAULT_TIMEOUT_MS = 25000;
const MAX_ATTEMPTS = 2; // one retry, only for transient provider responses (429/5xx)
const MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/** True when a provider key exists on the server. Never exposes the key itself. */
export function geminiConfigured(): boolean {
  return GEMINI_KEY_NAMES.some(n => !!process.env[n]?.trim());
}

/** Effective model: explicit argument, then GEMINI_MODEL, then the preserved default. */
export function geminiModel(explicit?: string): string {
  return explicit?.trim() || process.env['GEMINI_MODEL']?.trim() || GEMINI_MODEL;
}

export type ChatMsg = { role: 'user' | 'assistant'; content: string };
export type GeminiErrorCode =
  | 'not_configured' | 'invalid_key' | 'forbidden' | 'model_unavailable' | 'rate_limited'
  | 'provider_unavailable' | 'timeout' | 'network' | 'blocked' | 'empty' | 'invalid_request';
export type AgentReply = { ok: true; reply: string } | { ok: false; error: string; code?: GeminiErrorCode };

export type GeminiOptions = { timeoutMs?: number; retryDelayMs?: number; fetchFn?: typeof fetch };

/** Defensive input caps, applied again here even though callers validate: bounded history, merged turns. */
function sanitize(messages: ChatMsg[]): ChatMsg[] {
  const turns: ChatMsg[] = [];
  for (const m of messages.slice(-MAX_MESSAGES)) {
    const content = m.content.trim().slice(0, MAX_MESSAGE_CHARS);
    if (!content) continue;
    const last = turns[turns.length - 1];
    if (last && last.role === m.role) last.content = `${last.content}\n${content}`.slice(0, MAX_MESSAGE_CHARS * 2);
    else turns.push({ role: m.role, content });
  }
  while (turns.length && turns[0]!.role !== 'user') turns.shift();
  return turns;
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function retryDelayMs(res: Response, fallback: number): number {
  const header = Number(res.headers.get('retry-after'));
  if (Number.isFinite(header) && header >= 0) return Math.min(header * 1000, 5000);
  return fallback;
}

type GeminiJson = {
  promptFeedback?: { blockReason?: string };
  candidates?: { finishReason?: string; content?: { parts?: { text?: string; thought?: boolean }[] } }[];
};

export async function callGemini(
  name: string, systemPrompt: string, messages: ChatMsg[], model?: string, options: GeminiOptions = {},
): Promise<AgentReply> {
  const keys = GEMINI_KEY_NAMES.map(n => process.env[n]?.trim()).filter((k): k is string => !!k);
  if (!keys.length) {
    return { ok: false, code: 'not_configured', error: `${name}: o serviço de IA ainda não está configurado no servidor.` };
  }
  const turns = sanitize(messages);
  if (!turns.length) return { ok: false, code: 'invalid_request', error: 'Escreva uma mensagem para continuar.' };
  const effectiveModel = geminiModel(model);
  if (!MODEL_PATTERN.test(effectiveModel)) {
    console.error('Gemini model name rejected by local validation');
    return { ok: false, code: 'model_unavailable', error: `O modelo de IA configurado para ${name} não está disponível.` };
  }
  const doFetch = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const baseDelay = options.retryDelayMs ?? 600;
  const body = JSON.stringify({
    systemInstruction: { parts: [{ text: systemPrompt.slice(0, MAX_SYSTEM_CHARS) }] },
    contents: turns.map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
    generationConfig: { temperature: 0.4, maxOutputTokens: MAX_OUTPUT_TOKENS },
  });

  // A single key is configured today; the loop keeps room for a future fallback key.
  // Retries stay inside this call, so the caller's quota reservation is never duplicated.
  let last: AgentReply = { ok: false, code: 'provider_unavailable', error: `${name} está indisponível no momento. Tente novamente.` };
  for (const apiKey of keys) {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      let res: Response;
      try {
        res = await doFetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(effectiveModel)}:generateContent`, {
          method: 'POST',
          headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(timeoutMs),
          body,
        });
      } catch (err) {
        // Network/timeout outcomes are ambiguous (the provider may have generated),
        // so they are never retried automatically.
        const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
        console.error(timedOut ? 'Gemini request timed out' : 'Gemini request failed');
        return timedOut
          ? { ok: false, code: 'timeout', error: `${name} demorou demais para responder. Tente novamente em instantes.` }
          : { ok: false, code: 'network', error: `Falha de conexão com ${name}. Tente novamente.` };
      }
      if (!res.ok) {
        // Status only in logs: never the key, prompt, messages or provider payload.
        console.error('Gemini request rejected', res.status);
        const transient = res.status === 429 || res.status >= 500;
        if (transient && attempt < MAX_ATTEMPTS) { await sleep(retryDelayMs(res, baseDelay)); continue; }
        if (res.status === 400) {
          const text = (await res.text().catch(() => '')).slice(0, 2000);
          last = text.includes('API_KEY_INVALID')
            ? { ok: false, code: 'invalid_key', error: `A chave de acesso de ${name} é inválida. A equipe precisa verificar a configuração da IA.` }
            : { ok: false, code: 'invalid_request', error: `${name} não conseguiu processar esta mensagem. Tente reformular e enviar novamente.` };
          break;
        }
        if (res.status === 401) { last = { ok: false, code: 'invalid_key', error: `A chave de acesso de ${name} é inválida. A equipe precisa verificar a configuração da IA.` }; break; }
        if (res.status === 403) { last = { ok: false, code: 'forbidden', error: `${name} está sem acesso ao serviço de IA no momento.` }; break; }
        if (res.status === 404) return { ok: false, code: 'model_unavailable', error: `O modelo de IA configurado para ${name} não está disponível.` };
        if (res.status === 429) { last = { ok: false, code: 'rate_limited', error: 'Limite temporário do serviço de IA atingido. Tente novamente em instantes.' }; break; }
        if (res.status >= 500) { last = { ok: false, code: 'provider_unavailable', error: `${name} está indisponível no momento. Tente novamente em instantes.` }; break; }
        last = { ok: false, code: 'invalid_request', error: `${name} não conseguiu processar esta mensagem. Tente novamente.` };
        break;
      }
      let json: GeminiJson;
      try { json = (await res.json()) as GeminiJson; } catch {
        console.error('Gemini response malformed');
        return { ok: false, code: 'provider_unavailable', error: `${name} retornou uma resposta inválida. Tente novamente.` };
      }
      const candidate = json.candidates?.[0];
      const blocked = !!json.promptFeedback?.blockReason
        || ['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII'].includes(candidate?.finishReason ?? '');
      if (blocked) {
        return { ok: false, code: 'blocked', error: `${name} não pôde responder a esta mensagem. Reformule ou fale com a equipe.` };
      }
      const reply = candidate?.content?.parts?.filter(p => !p.thought).map(p => p.text ?? '').join('').trim().slice(0, MAX_REPLY_CHARS);
      return reply
        ? { ok: true, reply }
        : { ok: false, code: 'empty', error: `${name} não conseguiu responder a esta mensagem. Tente novamente.` };
    }
  }
  return last;
}
