import { NextRequest, NextResponse } from 'next/server';

import { sendSyncAlert } from '~/lib/order-sync/alerts';
import { reconcileOrders } from '~/lib/order-sync/run';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

// GET /api/cron/p21-order-reconcile — daily, called by Vercel Cron (see vercel.json).
// Enters any Awaiting Fulfillment BigCommerce order from the last 7 days that
// is not in P21 yet (e.g. a missed webhook). Requires
// `Authorization: Bearer $CRON_SECRET`, which Vercel Cron sends automatically.
// `?dryRun=1` runs the checks without writing; `?days=N` changes the window.

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;

  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const dryRun = request.nextUrl.searchParams.get('dryRun') === '1';
  const days = Number(request.nextUrl.searchParams.get('days')) || 7;

  try {
    const result = await reconcileOrders({ days, dryRun });
    const count = (action: string) => result.results.filter((r) => r.action === action).length;

    // eslint-disable-next-line no-console
    console.log(
      `[p21-order-reconcile] ${dryRun ? 'dry run, ' : ''}${result.checked} checked: ` +
        `${count('created')} created, ${count('duplicate')} already in P21, ${count('held')} held, ` +
        `${count('failed')} failed, ${count('skipped')} skipped`,
    );

    return NextResponse.json(result);
  } catch (error) {
    await sendSyncAlert('Daily P21 order reconciliation failed', [
      'The daily check for BigCommerce orders missing from P21 could not run:',
      `  ${error instanceof Error ? error.message : String(error)}`,
    ]);

    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Reconciliation failed' },
      { status: 500 },
    );
  }
}
