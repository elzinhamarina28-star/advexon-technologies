import { createServerFn } from '@tanstack/react-start';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';

/**
 * Honest AI configuration state for signed-in pages: whether a Gemini key is
 * present in this server environment. Only a boolean crosses to the client;
 * the key and model configuration never do. Configured does not mean a real
 * provider call has been validated yet.
 */
export const getGeminiStatus = createServerFn({ method: 'GET' })
  .middleware([requireSupabaseAuth])
  .handler(async (): Promise<{ configured: boolean }> => {
    const { geminiConfigured } = await import('./gemini');
    return { configured: geminiConfigured() };
  });
