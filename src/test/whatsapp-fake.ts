// In-memory Supabase stand-in for WhatsApp official-channel tests.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';

export type Row = Record<string, unknown>;
const CONFLICTS: Record<string, string[]> = {
  wa_contacts: ['company_id', 'wa_id'],
  wa_conversations: ['company_id', 'contact_id'],
  wa_channels: ['company_id'],
};

export function fakeWhatsAppDb(opts: {
  seed?: Record<string, Row[]>;
  rpc?: (fn: string, args: Record<string, unknown>) => { data: unknown; error: unknown };
} = {}) {
  const tables: Record<string, Row[]> = {
    companies: [], company_members: [], wa_channels: [], wa_contacts: [],
    wa_conversations: [], wa_messages: [], ...(opts.seed ?? {}),
  };
  let seq = 0;

  class QB implements PromiseLike<{ data: unknown; error: unknown }> {
    private filters: Array<(row: Row) => boolean> = [];
    private mode: 'select' | 'insert' | 'upsert' | 'update' = 'select';
    private payload: Row = {};
    private sortDesc = false;
    private max = Infinity;
    constructor(private table: string) {}
    select() { return this; }
    insert(payload: Row) { this.mode = 'insert'; this.payload = payload; return this; }
    upsert(payload: Row, _o: { onConflict: string }) { this.mode = 'upsert'; this.payload = payload; return this; }
    update(payload: Row) { this.mode = 'update'; this.payload = payload; return this; }
    eq(col: string, val: unknown) { this.filters.push(r => r[col] === val); return this; }
    in(col: string, vals: unknown[]) { this.filters.push(r => vals.includes(r[col])); return this; }
    lt(col: string, val: string) { this.filters.push(r => typeof r[col] === 'string' && (r[col] as string) < val); return this; }
    order(_col: string, o: { ascending: boolean }) { this.sortDesc = !o.ascending; return this; }
    limit(n: number) { this.max = n; return this; }
    private rows() {
      let out = tables[this.table]!.filter(r => this.filters.every(f => f(r)));
      if (this.sortDesc) out = [...out].reverse();
      return out.slice(0, this.max);
    }
    private run(): { data: unknown; error: unknown } {
      const rows = tables[this.table]!;
      if (this.mode === 'insert' || this.mode === 'upsert') {
        if (this.mode === 'upsert') {
          const keys = CONFLICTS[this.table] ?? ['id'];
          const found = rows.find(r => keys.every(k => r[k] === this.payload[k]));
          if (found) { Object.assign(found, this.payload); return { data: [found], error: null }; }
        }
        if (this.table === 'wa_messages' && this.payload['external_id']
          && rows.some(r => r['company_id'] === this.payload['company_id'] && r['external_id'] === this.payload['external_id'])) {
          return { data: null, error: { code: '23505' } };
        }
        if (this.table === 'wa_channels' && this.payload['phone_number_id']
          && rows.some(r => r['company_id'] !== this.payload['company_id'] && r['phone_number_id'] === this.payload['phone_number_id'])) {
          return { data: null, error: { code: '23505' } };
        }
        const row: Row = {
          id: `id-${++seq}`, created_at: new Date(1700000000000 + seq * 1000).toISOString(),
          ai_paused: false, delivery_status: null, provider_message_id: null, ...this.payload,
        };
        rows.push(row);
        return { data: [row], error: null };
      }
      if (this.mode === 'update') {
        const hit = this.rows();
        hit.forEach(r => Object.assign(r, this.payload));
        return { data: hit, error: null };
      }
      return { data: this.rows(), error: null };
    }
    async single() { const r = this.run(); const d = Array.isArray(r.data) ? r.data[0] : r.data; return { data: d ?? null, error: r.error ?? (d ? null : { code: 'PGRST116' }) }; }
    async maybeSingle() { const r = this.run(); const d = Array.isArray(r.data) ? r.data[0] : r.data; return { data: d ?? null, error: r.error }; }
    then<TResult1 = { data: unknown; error: unknown }, TResult2 = never>(
      onfulfilled?: ((value: { data: unknown; error: unknown }) => TResult1 | PromiseLike<TResult1>) | null,
      onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
    ): PromiseLike<TResult1 | TResult2> {
      return Promise.resolve(this.run()).then(onfulfilled, onrejected);
    }
  }

  const client = {
    from: (table: string) => new QB(table),
    rpc: async (fn: string, args: Record<string, unknown> = {}) =>
      opts.rpc ? opts.rpc(fn, args) : { data: null, error: { code: '42883' } },
  } as unknown as SupabaseClient<Database>;
  return { client, tables };
}

export const channelRow = (company_id: string, extra: Row = {}): Row => ({
  company_id, status: 'ativo', phone_number_id: '111222333', waba_id: '999888777',
  display_phone: '+55 17 99999-0000', access_token_ciphertext: null,
  ai_enabled: true, prompt: 'Seja breve.', business_hours: 'segunda a sexta, 9h às 18h',
  business_address: 'Rua Exemplo, 100', knowledge_base: 'Fazemos entrega na região central.',
  handoff_message: 'Vou chamar uma pessoa da equipe.', ...extra,
});
