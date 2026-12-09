import type { P21OrderSpec } from './map';

export function escapeXml(value: string | number): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

const tag = (name: string, value: string | number, indent = '  ') =>
  `${indent}<${name}>${escapeXml(value)}</${name}>`;

// Order XML for POST /sales/orders, in the same shape as the B2B portal's
// working request, plus one-time ship-to fields. P21's order import requires
// ContactId, so the contact is looked up or created before the order is sent.
export function buildOrderXml(order: P21OrderSpec): string {
  const { shipTo } = order;

  const lines = order.lines
    .map((line) =>
      [
        '    <OrderLine>',
        tag('LineNo', line.lineNo, '      '),
        tag('ItemId', line.itemId, '      '),
        tag('UnitQuantity', line.quantity, '      '),
        tag('UnitOfMeasure', 'EA', '      '),
        tag('UnitPrice', line.unitPrice, '      '),
        tag('ManualPriceOveride', 'Y', '      '),
        tag('QtyOrdered', line.quantity, '      '),
        tag('ExtendedPrice', line.extendedPrice, '      '),
        '    </OrderLine>',
      ].join('\n'),
    )
    .join('\n');

  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<Order>',
    tag('CustomerId', order.customerId),
    tag('CompanyId', order.companyId),
    tag('LocationId', order.locationId),
    tag('PoNo', order.poNo),
    tag('Taker', order.taker),
    tag('OrderDate', order.orderDate),
    tag('RequestedDate', order.requestedDate),
    tag('Approved', 'true'),
    ...(order.contactId ? [tag('ContactId', order.contactId)] : []),
    tag('ShipToId', shipTo.shipToId),
    tag('ShipToName', shipTo.name),
    tag('ShipToAddress1', shipTo.address1),
    tag('ShipToAddress2', shipTo.address2),
    tag('ShipToCity', shipTo.city),
    tag('OeHdrShip2State', shipTo.state),
    tag('ZipCode', shipTo.zipCode),
    tag('ShipToCountry', shipTo.country),
    tag('ShipToPhone', shipTo.phone),
    tag('ShipToMailAddress', shipTo.email),
    tag('PlacedByName', order.placedByName),
    tag('SourceLocationId', order.sourceLocationId),
    // Same as the hand-entered web orders: ship what is in stock, backorder the rest.
    // Without it P21 used "Order Complete", which holds the whole order until every
    // line is fully available.
    tag('PackingBasis', 'Partial'),
    tag('Quote', 'N'),
    '  <Lines>',
    lines,
    '  </Lines>',
    '</Order>',
  ].join('\n');
}
