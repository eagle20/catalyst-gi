import { NextRequest, NextResponse } from 'next/server';
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

import { syncOrder } from '~/lib/order-sync/run';
import { SYNCABLE_STATUS_IDS } from '~/lib/order-sync/sync';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// POST /api/webhooks/bigcommerce/orders — BigCommerce order webhook
// (scope store/order/statusUpdated). Enters an order in P21 when it reaches
// Awaiting Fulfillment.
//
// BigCommerce sends the secret we registered the webhook with in the
// `x-webhook-secret` header (see scripts/bc-order-webhook.ts). A non-2xx
// response makes BigCommerce retry, so failures return 500; held and duplicate
// orders return 200 (retrying would not change the outcome).

const PayloadSchema = z.object({
  scope: z.string(),
  data: z.object({
    type: z.string(),
    id: z.coerce.number().int().positive(),
    status: z.object({ new_status_id: z.coerce.number() }).optional(),
  }),
});

function hasValidSecret(request: NextRequest): boolean {
  const secret = process.env.BIGCOMMERCE_ORDER_WEBHOOK_SECRET;
  const received = request.headers.get('x-webhook-secret');

  if (!secret || !received) return false;

  const a = Buffer.from(secret);
  const b = Buffer.from(received);

  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(request: NextRequest) {
  if (!hasValidSecret(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const parsed = PayloadSchema.safeParse(await request.json().catch(() => null));

  if (!parsed.success || parsed.data.data.type !== 'order') {
    return NextResponse.json({ ignored: 'not an order event' });
  }

  const { id, status } = parsed.data.data;

  // Status changes to anything other than Awaiting Fulfillment need no work.
  if (status && !SYNCABLE_STATUS_IDS.has(status.new_status_id)) {
    return NextResponse.json({ ignored: `status ${status.new_status_id}` });
  }

  const result = await syncOrder(id, { source: `webhook ${parsed.data.scope}` });

  // eslint-disable-next-line no-console
  console.log(`[p21-order-sync] webhook #${id}: ${result.action} (${result.detail})`);

  return NextResponse.json(result, { status: result.action === 'failed' ? 500 : 200 });
}
