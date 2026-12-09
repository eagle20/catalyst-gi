import {
  createContact,
  createOrder,
  ensureContactLinkedToCustomer,
  findContactByEmail,
  findItem,
  findOrdersByPo,
  getOrderLines,
  type P21OrderLine,
  type P21OrderMatch,
} from '~/lib/p21/client';

import { getBcOrder } from './bigcommerce';
import { formatUnits, mapBcOrderToP21, type P21OrderSpec, toUnits } from './map';
import { buildOrderXml } from './xml';

// gitool.com in P21: every web order goes to this customer.
export const P21_WEB_CUSTOMER_ID = Number(process.env.P21_WEB_CUSTOMER_ID ?? 18381);
export const P21_WEB_ORDER_TAKER = process.env.P21_WEB_ORDER_TAKER ?? 'ADRIAN.PONCE';

// BigCommerce "Awaiting Fulfillment": paid and ready to ship.
export const SYNCABLE_STATUS_IDS = new Set([11]);

export type PrepareOutcome = 'ready' | 'held' | 'duplicate';

export interface PreparedOrder {
  bcOrderId: number;
  bcStatus: string;
  bcStatusId: number;
  outcome: PrepareOutcome;
  // Blocking problems: the order is held and nothing is sent to P21.
  issues: string[];
  // Worth knowing, but do not block (e.g. status during a manual dry run).
  warnings: string[];
  existingP21Orders: P21OrderMatch[];
  // Existing P21 contact for the buyer's email under the web customer; when
  // null a contact is created on submit.
  existingContactId: string | null;
  missingItems: string[];
  // P21 item description for each SKU that was found, as a sanity check.
  p21Items: Record<string, string>;
  totals: { bcSubtotal: string; linesTotal: string; match: boolean };
  order: P21OrderSpec;
  xml: string;
}

// Fetches a BigCommerce order, builds the P21 order and runs every check.
// Read-only: nothing is written to P21 or BigCommerce.
export async function prepareOrder(bcOrderId: number): Promise<PreparedOrder> {
  const bundle = await getBcOrder(bcOrderId);
  const mapping = mapBcOrderToP21(bundle, {
    customerId: P21_WEB_CUSTOMER_ID,
    taker: P21_WEB_ORDER_TAKER,
  });

  const issues = [...mapping.issues];
  const warnings: string[] = [];

  if (!SYNCABLE_STATUS_IDS.has(bundle.order.status_id)) {
    warnings.push(
      `Status is "${bundle.order.status}"; only Awaiting Fulfillment orders are synced automatically`,
    );
  }

  // Never create the same order twice: look for this PO under the web customer.
  const existingP21Orders = await findOrdersByPo(P21_WEB_CUSTOMER_ID, mapping.order.poNo);
  const liveOrders = existingP21Orders.filter((match) => !match.deleted && !match.cancelled);

  // P21's order import needs a contact: reuse one with the buyer's email.
  const { contact } = mapping.order;

  if (!contact.firstName && !contact.lastName) issues.push('Buyer has no name for the P21 contact');

  const existingContactId = await findContactByEmail(P21_WEB_CUSTOMER_ID, contact.email);

  // Every SKU must already exist in P21; otherwise hold the whole order.
  const skus = [...new Set(mapping.order.lines.map((line) => line.itemId).filter(Boolean))];
  const found = await Promise.all(skus.map(async (sku) => [sku, await findItem(sku)] as const));
  const p21Items = Object.fromEntries(
    found.flatMap(([sku, item]) => (item ? [[sku, item.description] as const] : [])),
  );
  const missingItems = found.filter(([, item]) => !item).map(([sku]) => sku);

  if (missingItems.length > 0) {
    issues.push(`Not found in P21: ${missingItems.join(', ')}`);
  }

  let outcome: PrepareOutcome = issues.length > 0 ? 'held' : 'ready';

  if (liveOrders.length > 0) outcome = 'duplicate';

  return {
    bcOrderId,
    bcStatus: bundle.order.status,
    bcStatusId: bundle.order.status_id,
    outcome,
    issues,
    warnings,
    existingP21Orders,
    existingContactId,
    missingItems,
    p21Items,
    totals: mapping.totals,
    order: mapping.order,
    xml: buildOrderXml(mapping.order),
  };
}

export interface SubmitResult {
  prepared: PreparedOrder;
  // P21 contact used (existing or newly created); set once resolved.
  contactId?: string;
  // Set only when an order was created in P21.
  p21OrderNo?: string;
  // What P21 stored, read back after creating the order.
  p21Lines: P21OrderLine[];
  // Differences between what was sent and what P21 stored.
  verifyIssues: string[];
}

// Compares the lines P21 stored with the lines that were sent.
export function verifyOrderLines(order: P21OrderSpec, stored: P21OrderLine[]): string[] {
  const issues: string[] = [];

  if (stored.length !== order.lines.length) {
    issues.push(`P21 has ${stored.length} lines, expected ${order.lines.length}`);
  }

  order.lines.forEach((line, index) => {
    const got = stored[index];

    if (!got) return;

    const label = `Line ${line.lineNo}`;

    if (got.itemId.toUpperCase() !== line.itemId.toUpperCase()) {
      issues.push(`${label}: P21 item ${got.itemId}, expected ${line.itemId}`);
    }

    if (got.qtyOrdered !== line.quantity) {
      issues.push(`${label}: P21 qty ${got.qtyOrdered}, expected ${line.quantity}`);
    }

    if (Math.round(got.unitPrice * 10000) !== toUnits(line.unitPrice, 4)) {
      issues.push(`${label}: P21 unit price ${got.unitPrice}, expected ${line.unitPrice}`);
    }
  });

  const storedCents = stored.reduce((sum, line) => sum + Math.round(line.extendedPrice * 100), 0);
  const expectedCents = order.lines.reduce((sum, line) => sum + toUnits(line.extendedPrice, 2), 0);

  if (storedCents !== expectedCents) {
    issues.push(
      `P21 line total ${formatUnits(storedCents, 2)}, expected ${formatUnits(expectedCents, 2)}`,
    );
  }

  return issues;
}

// Creates the order in P21 if every check passes, then reads it back and
// verifies the lines. All checks, including the duplicate PO lookup, are run
// again immediately before posting.
// With requireSyncableStatus (automatic runs) only Awaiting Fulfillment orders
// are created; the manual script can submit an order in any status.
export async function submitOrder(
  bcOrderId: number,
  { requireSyncableStatus = false }: { requireSyncableStatus?: boolean } = {},
): Promise<SubmitResult> {
  const prepared = await prepareOrder(bcOrderId);
  const statusBlocked = requireSyncableStatus && !SYNCABLE_STATUS_IDS.has(prepared.bcStatusId);

  if (prepared.outcome !== 'ready' || statusBlocked) {
    return { prepared, p21Lines: [], verifyIssues: [] };
  }

  const { companyId } = prepared.order;
  let contactId: string;

  if (prepared.existingContactId) {
    contactId = prepared.existingContactId;
    // Contacts must be linked to the customer for the order import to accept them.
    await ensureContactLinkedToCustomer(contactId, P21_WEB_CUSTOMER_ID, companyId);
  } else {
    contactId = await createContact(
      { addressId: P21_WEB_CUSTOMER_ID, ...prepared.order.contact },
      companyId,
    );
  }

  prepared.order.contactId = contactId;
  prepared.xml = buildOrderXml(prepared.order);

  const p21OrderNo = await createOrder(prepared.xml);
  const p21Lines = await getOrderLines(p21OrderNo);

  return {
    prepared,
    contactId,
    p21OrderNo,
    p21Lines,
    verifyIssues: verifyOrderLines(prepared.order, p21Lines),
  };
}
