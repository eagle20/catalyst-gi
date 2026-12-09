import { sendSyncAlert } from './alerts';
import { listBcOrderIds } from './bigcommerce';
import { prepareOrder, submitOrder, SYNCABLE_STATUS_IDS } from './sync';

// Automatic sync of BigCommerce orders into P21, used by the order webhook and
// the daily reconciliation cron.
//
// Safety switches (environment):
// - P21_ORDER_SYNC_ENABLED=true          nothing is written to P21 unless set
// - P21_ORDER_SYNC_MIN_ORDER_ID=<id>     first BigCommerce order to sync; older
//                                        orders were entered by hand and are
//                                        never touched

export type SyncAction = 'created' | 'duplicate' | 'held' | 'skipped' | 'failed';

export interface SyncOrderResult {
  bcOrderId: number;
  action: SyncAction;
  detail: string;
  p21OrderNo?: string;
}

interface SyncConfig {
  enabled: boolean;
  minOrderId: number | null;
}

function getSyncConfig(): SyncConfig {
  const minOrderId = Number(process.env.P21_ORDER_SYNC_MIN_ORDER_ID);

  return {
    enabled: process.env.P21_ORDER_SYNC_ENABLED === 'true',
    minOrderId: Number.isInteger(minOrderId) && minOrderId > 0 ? minOrderId : null,
  };
}

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

// Syncs one order: creates it in P21 when every check passes; alerts when it is
// held, fails or does not verify. `dryRun` runs the checks without writing.
export async function syncOrder(
  bcOrderId: number,
  { dryRun = false, source }: { dryRun?: boolean; source: string },
): Promise<SyncOrderResult> {
  const config = getSyncConfig();

  if (config.minOrderId === null) {
    return { bcOrderId, action: 'skipped', detail: 'P21_ORDER_SYNC_MIN_ORDER_ID is not set' };
  }

  if (bcOrderId < config.minOrderId) {
    return {
      bcOrderId,
      action: 'skipped',
      detail: `before first synced order ${config.minOrderId}`,
    };
  }

  if (dryRun || !config.enabled) {
    const prepared = await prepareOrder(bcOrderId);
    const statusNote = SYNCABLE_STATUS_IDS.has(prepared.bcStatusId)
      ? ''
      : `, status ${prepared.bcStatus}`;

    return {
      bcOrderId,
      action: 'skipped',
      detail: `${dryRun ? 'dry run' : 'sync disabled'}: would be ${prepared.outcome}${statusNote}`,
    };
  }

  try {
    const result = await submitOrder(bcOrderId, { requireSyncableStatus: true });
    const { prepared } = result;

    if (prepared.outcome === 'duplicate') {
      const orders = prepared.existingP21Orders.map((match) => match.orderNo).join(', ');

      return { bcOrderId, action: 'duplicate', detail: `already in P21: ${orders}` };
    }

    if (prepared.outcome === 'held') {
      await sendSyncAlert(`BigCommerce order #${bcOrderId} held, not entered in P21`, [
        `BigCommerce order #${bcOrderId} (${prepared.bcStatus}) was not entered in P21 because:`,
        ...prepared.issues.map((issue) => `  - ${issue}`),
        '',
        'Enter it in P21 by hand (PO = BigCommerce order number), or fix the problem; the',
        'daily reconciliation will retry it.',
        `Found by: ${source}`,
      ]);

      return { bcOrderId, action: 'held', detail: prepared.issues.join('; ') };
    }

    if (!result.p21OrderNo) {
      return { bcOrderId, action: 'skipped', detail: `status ${prepared.bcStatus}` };
    }

    if (result.verifyIssues.length > 0) {
      await sendSyncAlert(
        `P21 order ${result.p21OrderNo} does not match BigCommerce #${bcOrderId}`,
        [
          `P21 order ${result.p21OrderNo} was created for BigCommerce order #${bcOrderId},`,
          'but what P21 stored differs from the BigCommerce order:',
          ...result.verifyIssues.map((issue) => `  - ${issue}`),
          '',
          'Please check and correct the P21 order.',
        ],
      );
    }

    // eslint-disable-next-line no-console
    console.log(
      `[p21-order-sync] BigCommerce #${bcOrderId} -> P21 order ${result.p21OrderNo} (${source})`,
    );

    return {
      bcOrderId,
      action: 'created',
      detail: result.verifyIssues.length > 0 ? 'created, does not match' : 'created and verified',
      p21OrderNo: result.p21OrderNo,
    };
  } catch (error) {
    await sendSyncAlert(`BigCommerce order #${bcOrderId} failed to enter in P21`, [
      `Entering BigCommerce order #${bcOrderId} in P21 failed:`,
      `  ${errorMessage(error).slice(0, 2000)}`,
      '',
      'It will be retried (BigCommerce webhook retries and the daily reconciliation).',
      'Check P21 for an order with this PO before entering it by hand.',
      `Found by: ${source}`,
    ]);

    return { bcOrderId, action: 'failed', detail: errorMessage(error) };
  }
}

export interface ReconcileResult {
  since: string;
  checked: number;
  results: SyncOrderResult[];
}

// Catches orders the webhook missed: every Awaiting Fulfillment order modified
// in the last `days` days is synced (orders already in P21 are left alone).
export async function reconcileOrders({
  days = 7,
  dryRun = false,
}: { days?: number; dryRun?: boolean } = {}): Promise<ReconcileResult> {
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const ids = (
    await Promise.all([...SYNCABLE_STATUS_IDS].map((statusId) => listBcOrderIds(statusId, since)))
  ).flat();

  // One at a time: keeps P21 load low and the logs readable.
  const results = await [...new Set(ids)]
    .sort((a, b) => a - b)
    .reduce<Promise<SyncOrderResult[]>>(async (previous, bcOrderId) => {
      const done = await previous;

      return [...done, await syncOrder(bcOrderId, { dryRun, source: 'daily reconciliation' })];
    }, Promise.resolve([]));

  return { since: since.toISOString(), checked: results.length, results };
}
