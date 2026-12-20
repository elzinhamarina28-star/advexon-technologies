import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';

export type Inbound = {
  waId: string; name?: string | null; body: string; externalId: string;
  /** Meta message timestamp (official webhook); absent in the simulator. */
  occurredAt?: string | null;
};
export type IngestResult = { duplicate: true } | { duplicate: false; messageId: string; conversationId: string };

const missingColumn = (error: { code?: string } | null) =>
  error?.code === '42703' || error?.code === 'PGRST204';

async function contactAndConversation(
  client: SupabaseClient<Database>, companyId: string, waId: string,
  name: string | null | undefined, lastInboundAt: string | null,
) {
  const { data: contact, error: e1 } = await client.from('wa_contacts')
    .upsert({ company_id: companyId, wa_id: waId, ...(name ? { name } : {}) }, { onConflict: 'company_id,wa_id' })
    .select('id').single();
  if (e1 || !contact) throw new Error('Falha ao registrar contato.');
  const now = new Date().toISOString();
  const base = { company_id: companyId, contact_id: contact.id, last_message_at: now };
  // last_inbound_at drives the official 24h window (migration 0013). Before it
  // is applied the column is absent: retry without it instead of losing the
  // message; the sender then treats the window conservatively.
  let conv: { id: string } | null = null;
  if (lastInboundAt) {
    const res = await client.from('wa_conversations')
      .upsert({ ...base, last_inbound_at: lastInboundAt }, { onConflict: 'company_id,contact_id' })
      .select('id').single();
    if (!res.error) conv = res.data;
    else if (!missingColumn(res.error)) throw new Error('Falha ao registrar conversa.');
  }
  if (!conv) {
    const res = await client.from('wa_conversations')
      .upsert(base, { onConflict: 'company_id,contact_id' })
      .select('id').single();
    if (res.error || !res.data) throw new Error('Falha ao registrar conversa.');
    conv = res.data;
  }
  return { contactId: contact.id, conversationId: conv.id };
}

/** Shared by the simulator (member client, RLS) and the official webhook (service client). */
export async function ingestInbound(client: SupabaseClient<Database>, companyId: string, msg: Inbound): Promise<IngestResult> {
  const occurredAt = msg.occurredAt ?? null;
  const { conversationId } = await contactAndConversation(
    client, companyId, msg.waId, msg.name, occurredAt ?? new Date().toISOString());
  const { data: m, error: e3 } = await client.from('wa_messages')
    .insert({
      company_id: companyId, conversation_id: conversationId, direction: 'in', sender: 'contact',
      body: msg.body.slice(0, 4000), external_id: msg.externalId,
      ...(occurredAt ? { created_at: occurredAt } : {}),
    })
    .select('id').single();
  if (e3?.code === '23505') return { duplicate: true };
  if (e3 || !m) throw new Error('Falha ao registrar mensagem.');
  return { duplicate: false, messageId: m.id, conversationId };
}

/** Business-app echo (coexistence): stored as a team message, never answered. */
export async function ingestEcho(
  client: SupabaseClient<Database>, companyId: string,
  msg: { toWaId: string; body: string; externalId: string; occurredAt?: string | null },
): Promise<IngestResult> {
  const { conversationId } = await contactAndConversation(client, companyId, msg.toWaId, null, null);
  const { data: m, error } = await client.from('wa_messages')
    .insert({
      company_id: companyId, conversation_id: conversationId, direction: 'out', sender: 'human',
      body: msg.body.slice(0, 4000), external_id: msg.externalId,
      ...(msg.occurredAt ? { created_at: msg.occurredAt } : {}),
    })
    .select('id').single();
  if (error?.code === '23505') return { duplicate: true };
  if (error || !m) throw new Error('Falha ao registrar mensagem.');
  return { duplicate: false, messageId: m.id, conversationId };
}
