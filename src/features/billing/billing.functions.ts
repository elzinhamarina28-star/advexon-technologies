import { createServerFn } from '@tanstack/react-start';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';

/**
 * Honest checkout state for the signed-in subscription page: whether the
 * Kiwify webhook receiving side is configured in this environment.
 * Only a boolean crosses to the client; no secret or product map is exposed.
 */
export const getBillingIntegrationStatus = createServerFn({ method: 'GET' })
  .middleware([requireSupabaseAuth])
  .handler(async (): Promise<{ receivingConfigured: boolean }> => {
    const { kiwifyReceivingConfigured } = await import('./kiwify.server');
    return { receivingConfigured: kiwifyReceivingConfigured() };
  });
