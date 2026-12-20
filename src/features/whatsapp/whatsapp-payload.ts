// Pure parser for documented Meta WhatsApp webhook payloads (unit tested).
// Unknown fields/types never throw: they become a stored placeholder or are
// ignored, so a new Meta event type cannot break message registration.

export type InboundEvent = {
  kind: 'message';
  phoneNumberId: string;
  wabaId: string | null;
  externalId: string;
  fromWaId: string;
  contactName: string | null;
  /** Text stored in the inbox (placeholder for non-text types). */
  body: string;
  /** Only text-like messages may trigger the automatic attendant. */
  textLike: boolean;
  occurredAt: string | null;
};
export type StatusEvent = {
  kind: 'status';
  phoneNumberId: string;
  providerMessageId: string;
  status: 'enviado' | 'entregue' | 'lido' | 'falhou';
  errorSummary: string | null;
  occurredAt: string | null;
};
export type EchoEvent = {
  kind: 'echo';
  phoneNumberId: string;
  externalId: string;
  toWaId: string;
  body: string;
  occurredAt: string | null;
};
export type WhatsAppEvent = InboundEvent | StatusEvent | EchoEvent;

const MAX_EVENTS = 100;
const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown, max = 4000): string | null =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null;
const waId = (v: unknown): string | null => {
  const s = typeof v === 'string' ? v.replace(/^\+/, '') : '';
  return /^\d{8,15}$/.test(s) ? s : null;
};

function occurredAt(v: unknown): string | null {
  const seconds = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : NaN;
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  const date = new Date(seconds * 1000);
  // Reject absurd/future timestamps instead of inventing a window start.
  if (Number.isNaN(date.getTime()) || date.getTime() > Date.now() + 24 * 3600 * 1000) return null;
  return date.toISOString();
}

const MEDIA_LABEL: Record<string, string> = {
  image: 'Imagem recebida', video: 'Vídeo recebido', audio: 'Áudio recebido',
  voice: 'Áudio recebido', document: 'Documento recebido', sticker: 'Figurinha recebida',
};

function messageBody(msg: Record<string, unknown>): { body: string; textLike: boolean } {
  const type = str(msg['type'], 40) ?? 'unknown';
  const text = str(obj(msg['text'])['body']);
  if (type === 'text' && text) return { body: text, textLike: true };
  const button = str(obj(msg['button'])['text']);
  if (button) return { body: button, textLike: true };
  const interactive = obj(msg['interactive']);
  const reply = str(obj(interactive['button_reply'])['title']) ?? str(obj(interactive['list_reply'])['title']);
  if (reply) return { body: reply, textLike: true };
  if (MEDIA_LABEL[type]) {
    const caption = str(obj(msg[type])['caption']);
    const filename = type === 'document' ? str(obj(msg[type])['filename'], 200) : null;
    const extra = caption ?? filename;
    return { body: `[${MEDIA_LABEL[type]}${extra ? `: ${extra}` : ''}]`, textLike: false };
  }
  if (type === 'location') {
    const loc = obj(msg['location']);
    const place = str(loc['name'], 200) ?? str(loc['address'], 300);
    return { body: `[Localização recebida${place ? `: ${place}` : ''}]`, textLike: false };
  }
  if (type === 'contacts') return { body: '[Contato compartilhado recebido]', textLike: false };
  if (type === 'reaction') {
    const emoji = str(obj(msg['reaction'])['emoji'], 16);
    return { body: `[Reação recebida${emoji ? `: ${emoji}` : ''}]`, textLike: false };
  }
  if (type === 'order') return { body: '[Pedido recebido pelo catálogo do WhatsApp]', textLike: false };
  if (type === 'system') return { body: '[Aviso do sistema do WhatsApp]', textLike: false };
  if (type === 'unsupported' || type === 'unknown') {
    return { body: '[Mensagem em formato ainda não suportado recebida]', textLike: false };
  }
  return { body: `[Mensagem do tipo ${type} recebida]`, textLike: false };
}

const STATUS_MAP: Record<string, StatusEvent['status']> = {
  sent: 'enviado', delivered: 'entregue', read: 'lido', failed: 'falhou',
};

/** Parses a verified webhook payload into normalized events. */
export function parseWhatsAppPayload(payload: unknown): WhatsAppEvent[] {
  const root = obj(payload);
  if (root['object'] !== 'whatsapp_business_account') return [];
  const events: WhatsAppEvent[] = [];
  for (const entryRaw of arr(root['entry'])) {
    const entry = obj(entryRaw);
    const wabaId = str(entry['id'], 64);
    for (const changeRaw of arr(entry['changes'])) {
      const change = obj(changeRaw);
      const field = str(change['field'], 64);
      const value = obj(change['value']);
      const phoneNumberId = str(obj(value['metadata'])['phone_number_id'], 64);
      if (!phoneNumberId) continue;

      if (field === 'messages') {
        const contacts = arr(value['contacts']).map(c => obj(c));
        for (const msgRaw of arr(value['messages'])) {
          if (events.length >= MAX_EVENTS) return events;
          const msg = obj(msgRaw);
          const externalId = str(msg['id'], 200);
          const from = waId(msg['from']);
          if (!externalId || !from) continue;
          const contact = contacts.find(c => waId(c['wa_id']) === from);
          const { body, textLike } = messageBody(msg);
          events.push({
            kind: 'message', phoneNumberId, wabaId, externalId, fromWaId: from,
            contactName: str(obj(contact?.['profile'])['name'], 80),
            body, textLike, occurredAt: occurredAt(msg['timestamp']),
          });
        }
        for (const statusRaw of arr(value['statuses'])) {
          if (events.length >= MAX_EVENTS) return events;
          const st = obj(statusRaw);
          const providerMessageId = str(st['id'], 200);
          const status = STATUS_MAP[str(st['status'], 40) ?? ''];
          if (!providerMessageId || !status) continue;
          const firstError = obj(arr(st['errors'])[0]);
          const code = typeof firstError['code'] === 'number' ? firstError['code'] : null;
          const title = str(firstError['title'], 200);
          events.push({
            kind: 'status', phoneNumberId, providerMessageId, status,
            errorSummary: status === 'falhou'
              ? (code ? `Meta ${code}${title ? `: ${title}` : ''}` : title ?? 'A Meta informou falha na entrega.').slice(0, 500)
              : null,
            occurredAt: occurredAt(st['timestamp']),
          });
        }
      } else if (field === 'smb_message_echoes') {
        // Coexistence: messages the business sent from the WhatsApp app.
        for (const echoRaw of arr(value['message_echoes'])) {
          if (events.length >= MAX_EVENTS) return events;
          const echo = obj(echoRaw);
          const externalId = str(echo['id'], 200);
          const to = waId(echo['to']);
          if (!externalId || !to) continue;
          events.push({
            kind: 'echo', phoneNumberId, externalId, toWaId: to,
            body: messageBody(echo).body, occurredAt: occurredAt(echo['timestamp']),
          });
        }
      }
      // Other documented fields (template status, quality, account updates…)
      // are acknowledged and ignored: they never create messages or replies.
    }
  }
  return events;
}
