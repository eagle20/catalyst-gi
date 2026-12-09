import { describe, expect, it } from 'vitest';

import type { BcOrderBundle, BcOrderProduct } from './bigcommerce';
import { formatUnits, mapBcOrderToP21, p21LocalDateTime, stateCode, toUnits } from './map';
import { buildOrderXml } from './xml';

const address = {
  first_name: 'Pat',
  last_name: 'Buyer',
  company: 'Acme Machining',
  street_1: '123 Main St',
  street_2: 'Suite 4',
  city: 'Burbank',
  state: 'California',
  zip: '91502',
  country: 'United States',
  country_iso2: 'US',
  phone: '818-555-0100',
  email: 'pat@example.com',
};

const product = (overrides: Partial<BcOrderProduct> = {}): BcOrderProduct => ({
  id: 1,
  name: 'Drill bit',
  sku: 'MIL48-89-2803',
  type: 'physical',
  quantity: 2,
  price_ex_tax: '12.5000',
  total_ex_tax: '25.0000',
  ...overrides,
});

const bundle = (overrides: Partial<BcOrderBundle> = {}): BcOrderBundle => ({
  order: {
    id: 100234,
    status: 'Awaiting Fulfillment',
    status_id: 11,
    currency_code: 'USD',
    subtotal_ex_tax: '45.9900',
    billing_address: { ...address, email: 'billing@example.com' },
  },
  products: [
    product(),
    product({
      id: 2,
      sku: 'DEW DCG418B',
      price_ex_tax: '20.9900',
      total_ex_tax: '20.9900',
      quantity: 1,
    }),
  ],
  shippingAddresses: [{ ...address, id: 7 }],
  ...overrides,
});

const options = { customerId: 18381, taker: 'ADRIAN.PONCE', now: new Date('2026-12-07T10:00:00Z') };

describe('money helpers', () => {
  it('parses decimal strings exactly', () => {
    expect(toUnits('12.3400', 2)).toBe(1234);
    expect(toUnits('0.1', 2)).toBe(10);
    expect(toUnits('7', 2)).toBe(700);
    expect(toUnits('1.2345', 4)).toBe(12345);
    expect(toUnits('1.005', 2)).toBe(101);
  });

  it('formats units back to decimals', () => {
    expect(formatUnits(1234, 2)).toBe('12.34');
    expect(formatUnits(5, 2)).toBe('0.05');
  });
});

describe('stateCode', () => {
  it('maps US and Canadian names to two-letter codes', () => {
    expect(stateCode('California', 'US')).toBe('CA');
    expect(stateCode('new york', 'US')).toBe('NY');
    expect(stateCode('Ontario', 'CA')).toBe('ON');
    expect(stateCode('tx', 'US')).toBe('TX');
  });

  it('returns null for an unknown US state and passes other countries through', () => {
    expect(stateCode('Narnia', 'US')).toBeNull();
    expect(stateCode('Bavaria', 'DE')).toBe('Bavaria');
  });
});

describe('p21LocalDateTime', () => {
  it('uses the Pacific calendar day, not the UTC one', () => {
    // 8:45 PM Pacific on Dec 6 is already Dec 7 in UTC.
    expect(p21LocalDateTime(new Date('2026-12-07T04:45:24Z'))).toBe('2026-12-06T20:45:24');
  });

  it('follows daylight saving time', () => {
    expect(p21LocalDateTime(new Date('2026-07-01T06:30:00Z'))).toBe('2026-06-30T23:30:00');
  });
});

describe('mapBcOrderToP21', () => {
  it('builds the order per the agreed rules', () => {
    const { order, issues, totals } = mapBcOrderToP21(bundle(), options);

    expect(issues).toEqual([]);
    expect(totals).toEqual({ bcSubtotal: '45.99', linesTotal: '45.99', match: true });
    expect(order).toMatchObject({
      customerId: 18381,
      poNo: '100234',
      taker: 'ADRIAN.PONCE',
      placedByName: 'Pat Buyer',
      contact: {
        firstName: 'Pat',
        lastName: 'Buyer',
        phone: '818-555-0100',
        email: 'pat@example.com',
      },
      orderDate: '2026-12-07T02:00:00',
      requestedDate: '2026-12-14T02:00:00',
      shipTo: {
        shipToId: 18381,
        name: 'Acme Machining',
        address1: '123 Main St',
        address2: 'Suite 4',
        city: 'Burbank',
        state: 'CA',
        zipCode: '91502',
        country: 'US',
        phone: '818-555-0100',
        email: 'pat@example.com',
      },
    });
    expect(order.lines).toEqual([
      {
        lineNo: 1,
        itemId: 'MIL48-89-2803',
        quantity: 2,
        unitPrice: '12.50',
        extendedPrice: '25.00',
      },
      { lineNo: 2, itemId: 'DEW DCG418B', quantity: 1, unitPrice: '20.99', extendedPrice: '20.99' },
    ]);
  });

  it('keeps the SKU exactly and unit prices with more than 2 decimals', () => {
    const { order } = mapBcOrderToP21(
      bundle({
        order: { ...bundle().order, subtotal_ex_tax: '3.7000' },
        products: [
          product({
            sku: 'ABC12-34',
            quantity: 10,
            price_ex_tax: '0.3700',
            total_ex_tax: '3.7000',
          }),
        ],
      }),
      options,
    );

    expect(order.lines[0]).toMatchObject({ itemId: 'ABC12-34', unitPrice: '0.37' });

    const fractional = mapBcOrderToP21(
      bundle({
        order: { ...bundle().order, subtotal_ex_tax: '12.3500' },
        products: [product({ quantity: 10, price_ex_tax: '1.2345', total_ex_tax: '12.3500' })],
      }),
      options,
    );

    expect(fractional.order.lines[0]?.unitPrice).toBe('1.2345');
    expect(fractional.issues).toEqual([]);
  });

  it('uses the contact name when there is no company', () => {
    const { order } = mapBcOrderToP21(
      bundle({ shippingAddresses: [{ ...address, company: '', id: 7 }] }),
      options,
    );

    expect(order.shipTo.name).toBe('Pat Buyer');
  });

  it('falls back to billing phone and email when the shipping address has none', () => {
    const { order } = mapBcOrderToP21(
      bundle({ shippingAddresses: [{ ...address, phone: '', email: '', id: 7 }] }),
      options,
    );

    expect(order.shipTo.phone).toBe('818-555-0100');
    expect(order.shipTo.email).toBe('billing@example.com');
  });

  it('flags a totals mismatch (ex tax, freight and discounts)', () => {
    const { issues, totals } = mapBcOrderToP21(
      bundle({ order: { ...bundle().order, subtotal_ex_tax: '50.0000' } }),
      options,
    );

    expect(totals.match).toBe(false);
    expect(issues).toContain('Line total 45.99 does not match BigCommerce subtotal 50.00');
  });

  it('flags lines whose quantity × price does not equal the line total', () => {
    const { issues } = mapBcOrderToP21(
      bundle({
        order: { ...bundle().order, subtotal_ex_tax: '24.0000' },
        products: [product({ total_ex_tax: '24.0000' })],
      }),
      options,
    );

    expect(issues.some((issue) => issue.includes('but BigCommerce line total is 24.0000'))).toBe(
      true,
    );
  });

  it('holds orders it cannot represent faithfully', () => {
    expect(mapBcOrderToP21(bundle({ shippingAddresses: [] }), options).issues).toContain(
      'Order has no shipping address',
    );
    expect(
      mapBcOrderToP21(
        bundle({
          shippingAddresses: [
            { ...address, id: 1 },
            { ...address, id: 2 },
          ],
        }),
        options,
      ).issues,
    ).toContain('Order ships to 2 addresses; only one is supported');
    expect(
      mapBcOrderToP21(
        bundle({
          products: [product({ sku: ' ' })],
          order: { ...bundle().order, subtotal_ex_tax: '25' },
        }),
        options,
      ).issues,
    ).toContain('Line 1 (Drill bit) has no SKU');
    expect(
      mapBcOrderToP21(
        bundle({
          products: [product({ type: 'digital' })],
          order: { ...bundle().order, subtotal_ex_tax: '25' },
        }),
        options,
      ).issues,
    ).toContain('Line 1 (Drill bit) is a digital product');
    expect(
      mapBcOrderToP21(
        bundle({ shippingAddresses: [{ ...address, state: 'Narnia', id: 7 }] }),
        options,
      ).issues,
    ).toContain('Unrecognised state "Narnia" for US');
  });
});

describe('buildOrderXml', () => {
  it('produces the portal-compatible order XML with one-time ship-to and contact', () => {
    const xml = buildOrderXml(mapBcOrderToP21(bundle(), options).order);

    expect(xml).toContain('<CustomerId>18381</CustomerId>');
    expect(xml).toContain('<PoNo>100234</PoNo>');
    expect(xml).toContain('<Taker>ADRIAN.PONCE</Taker>');
    expect(xml).toContain('<ShipToId>18381</ShipToId>');
    expect(xml).toContain('<ShipToName>Acme Machining</ShipToName>');
    expect(xml).toContain('<OeHdrShip2State>CA</OeHdrShip2State>');
    expect(xml).toContain('<PlacedByName>Pat Buyer</PlacedByName>');
    expect(xml).toContain('<ShipToMailAddress>pat@example.com</ShipToMailAddress>');
    expect(xml).toContain('<ItemId>MIL48-89-2803</ItemId>');
    expect(xml).toContain('<ManualPriceOveride>Y</ManualPriceOveride>');
    expect(xml).not.toContain('<ContactId>');
    expect(xml.match(/<OrderLine>/g)).toHaveLength(2);
  });

  it('includes ContactId once the contact is resolved', () => {
    const order = { ...mapBcOrderToP21(bundle(), options).order, contactId: '5701' };

    expect(buildOrderXml(order)).toContain('<ContactId>5701</ContactId>');
  });

  it('escapes XML special characters', () => {
    const order = mapBcOrderToP21(
      bundle({ shippingAddresses: [{ ...address, company: 'Smith & Sons <West>', id: 7 }] }),
      options,
    ).order;

    expect(buildOrderXml(order)).toContain(
      '<ShipToName>Smith &amp; Sons &lt;West&gt;</ShipToName>',
    );
  });
});
