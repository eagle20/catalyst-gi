/**
 * BigCommerce → P21 order sync for one order.
 *
 *   npx dotenv -e .env.local -- npx tsx scripts/p21-order-sync.ts <bigcommerce-order-id> [--json] [--submit]
 *
 * Fetches the BigCommerce order, builds the P21 order and runs every check
 * (duplicate PO, SKUs exist in P21, totals match). Without --submit this is a
 * dry run and nothing is written. With --submit, a READY order is created in
 * P21 LIVE and read back to verify the lines.
 *
 * Needs BIGCOMMERCE_STORE_HASH, BIGCOMMERCE_ACCESS_TOKEN (Orders: read-only)
 * and the P21 API login (P21_API_* or CONTACT_API_*) in .env.local.
 */
/* eslint-disable no-console */
import { prepareOrder, submitOrder } from '../lib/order-sync/sync';

async function main() {
  const args = process.argv.slice(2);
  const orderId = Number(args.find((arg) => !arg.startsWith('--')));

  if (!Number.isInteger(orderId) || orderId <= 0) {
    console.error('Usage: tsx scripts/p21-order-sync.ts <bigcommerce-order-id> [--json]');
    process.exit(1);
  }

  if (args.includes('--submit')) {
    const submitted = await submitOrder(orderId);
    const { prepared } = submitted;

    if (!submitted.p21OrderNo) {
      console.log(`Not submitted: outcome ${prepared.outcome.toUpperCase()}`);
      prepared.issues.forEach((issue) => console.log(`  ✗ ${issue}`));
      prepared.existingP21Orders.forEach((match) =>
        console.log(`  existing P21 order ${match.orderNo}`),
      );
      process.exit(2);
    }

    const contactNote = prepared.existingContactId ? 'existing' : 'new';

    console.log(
      `\nCreated P21 order ${submitted.p21OrderNo} for BigCommerce #${orderId} (contact ${submitted.contactId ?? '?'}, ${contactNote})\n`,
    );
    console.table(submitted.p21Lines);

    if (submitted.verifyIssues.length > 0) {
      console.log('VERIFY FAILED:');
      submitted.verifyIssues.forEach((issue) => console.log(`  ✗ ${issue}`));
      process.exit(3);
    }

    console.log(`Verified: P21 lines match BigCommerce (${prepared.totals.bcSubtotal})`);

    return;
  }

  const result = await prepareOrder(orderId);

  if (args.includes('--json')) {
    console.log(JSON.stringify(result, null, 2));

    return;
  }

  const { order, totals } = result;

  console.log(
    `\nBigCommerce order #${result.bcOrderId} (${result.bcStatus}) — DRY RUN, nothing written\n`,
  );
  console.log(`Outcome: ${result.outcome.toUpperCase()}`);

  if (result.existingP21Orders.length > 0) {
    console.log('Existing P21 orders with this PO:');
    result.existingP21Orders.forEach((match) =>
      console.log(
        `  - ${match.orderNo}${match.deleted ? ' (deleted)' : ''}${match.cancelled ? ' (cancelled)' : ''}`,
      ),
    );
  }

  result.issues.forEach((issue) => console.log(`  ✗ ${issue}`));
  result.warnings.forEach((warning) => console.log(`  ! ${warning}`));

  console.log(`\nCustomer ${order.customerId}, PO ${order.poNo}, taker ${order.taker}`);
  console.log(`Placed by: ${order.placedByName}  ${order.shipTo.phone}  ${order.shipTo.email}`);
  console.log(
    result.existingContactId
      ? `P21 contact: existing ${result.existingContactId}`
      : `P21 contact: none for ${order.contact.email}; created under ${order.customerId} on submit`,
  );
  console.log('Ship to:');
  console.log(`  ${order.shipTo.name}`);
  console.log(
    `  ${order.shipTo.address1}${order.shipTo.address2 ? `, ${order.shipTo.address2}` : ''}`,
  );
  console.log(
    `  ${order.shipTo.city}, ${order.shipTo.state} ${order.shipTo.zipCode} ${order.shipTo.country}`,
  );

  console.log('\nLines:');
  console.table(
    order.lines.map((line) => ({
      line: line.lineNo,
      sku: line.itemId,
      qty: line.quantity,
      unitPrice: line.unitPrice,
      extended: line.extendedPrice,
      p21Item: result.p21Items[line.itemId] ?? 'NOT FOUND',
    })),
  );

  console.log(
    `Totals (ex tax, freight, discounts): BigCommerce ${totals.bcSubtotal} vs lines ${totals.linesTotal} — ${totals.match ? 'match' : 'MISMATCH'}`,
  );
  console.log('\nP21 order XML that would be sent:\n');
  console.log(result.xml);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
