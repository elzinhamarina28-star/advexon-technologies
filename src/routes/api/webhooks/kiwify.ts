import { createFileRoute } from '@tanstack/react-router';

// Neutralized duplicate: the only Kiwify webhook endpoint is the documented
// public one, POST /api/public/webhooks/kiwify (see docs/kiwify-webhook.md).
// This alias processes nothing, so deliveries sent here by mistake can never
// activate or change a subscription.
export const Route = createFileRoute('/api/webhooks/kiwify')({
  server: { handlers: {
    POST: async () => Response.json(
      { message: 'Endpoint não utilizado. Use /api/public/webhooks/kiwify.' },
      { status: 404, headers: { 'Cache-Control': 'no-store' } },
    ),
  } },
});
