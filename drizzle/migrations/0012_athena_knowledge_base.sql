-- Bloco 3: Athena simulator knowledge base.
-- Address and free-text knowledge live on the company's own wa_channels row, so the
-- existing RLS applies unchanged: members read, only the owner edits. No content is
-- seeded; empty means "not registered" and Athena must not invent it.
ALTER TABLE public.wa_channels
  ADD COLUMN IF NOT EXISTS business_address text NOT NULL DEFAULT ''
    CHECK (length(business_address) <= 500),
  ADD COLUMN IF NOT EXISTS knowledge_base text NOT NULL DEFAULT ''
    CHECK (length(knowledge_base) <= 8000);
