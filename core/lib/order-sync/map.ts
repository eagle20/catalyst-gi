import type { BcAddress, BcOrderBundle } from './bigcommerce';

// Builds the P21 order for a BigCommerce order and checks it, without any I/O.
//
// Rules (agreed with the business):
// - Customer is always gitool.com (P21 customer 18381).
// - Ship-to and contact are one-time fields on the order, from the shipping
//   address the buyer entered. The contact is the buyer, reused by email or
//   created under the customer (P21's order import requires a ContactId).
// - PO number = BigCommerce order number.
// - Lines: SKU exactly, same quantity, same unit price (ex tax).
// - Totals must match excluding tax, freight and discounts.

export interface P21OrderLineSpec {
  lineNo: number;
  itemId: string;
  quantity: number;
  unitPrice: string; // decimal string, up to 4 places
  extendedPrice: string; // decimal string, 2 places
}

export interface P21OrderSpec {
  customerId: number;
  companyId: string;
  locationId: number;
  sourceLocationId: number;
  taker: string;
  poNo: string;
  orderDate: string;
  requestedDate: string;
  shipTo: {
    shipToId: number;
    name: string;
    address1: string;
    address2: string;
    city: string;
    state: string;
    zipCode: string;
    country: string;
    phone: string;
    email: string;
  };
  placedByName: string;
  // Buyer details for the P21 contact (found by email or created under the
  // customer). contactId is filled in just before the order is created.
  contact: { firstName: string; lastName: string; phone: string; email: string };
  contactId?: string;
  lines: P21OrderLineSpec[];
}

export interface MappingResult {
  order: P21OrderSpec;
  // Problems that must stop the order from being sent to P21.
  issues: string[];
  totals: { bcSubtotal: string; linesTotal: string; match: boolean };
}

export interface MappingOptions {
  customerId: number;
  taker: string;
  companyId?: string;
  locationId?: number;
  now?: Date;
}

// --- Money ------------------------------------------------------------------

// Parses a decimal string into an integer number of 1/10^scale units, exactly.
export function toUnits(value: string, scale: number): number {
  const match = /^\s*(-)?(\d*)(?:\.(\d*))?\s*$/.exec(value);

  if (!match || (match[2] === '' && (match[3] ?? '') === '')) {
    throw new Error(`Not a decimal amount: "${value}"`);
  }

  const [, sign, whole = '', fraction = ''] = match;
  // Round half up on the first digit beyond the scale.
  const kept = fraction.slice(0, scale).padEnd(scale, '0');
  const roundUp = Number(fraction.charAt(scale) || '0') >= 5 ? 1 : 0;
  const units = Number(whole || '0') * 10 ** scale + Number(kept || '0') + roundUp;

  return sign ? -units : units;
}

export function formatUnits(units: number, scale: number): string {
  const sign = units < 0 ? '-' : '';
  const abs = Math.abs(units);
  const whole = Math.floor(abs / 10 ** scale);
  const fraction = String(abs % 10 ** scale).padStart(scale, '0');

  return scale > 0 ? `${sign}${whole}.${fraction}` : `${sign}${whole}`;
}

// Unit price as the shortest exact decimal (at least 2 places), e.g. "12.5" -> "12.50".
function formatUnitPrice(value: string): string {
  const formatted = formatUnits(toUnits(value, 4), 4);

  return formatted.replace(/(\.\d{2}\d*?)0+$/, '$1');
}

// --- Addresses ----------------------------------------------------------------

const US_STATES: Record<string, string> = {
  alabama: 'AL',
  alaska: 'AK',
  arizona: 'AZ',
  arkansas: 'AR',
  california: 'CA',
  colorado: 'CO',
  connecticut: 'CT',
  delaware: 'DE',
  'district of columbia': 'DC',
  florida: 'FL',
  georgia: 'GA',
  hawaii: 'HI',
  idaho: 'ID',
  illinois: 'IL',
  indiana: 'IN',
  iowa: 'IA',
  kansas: 'KS',
  kentucky: 'KY',
  louisiana: 'LA',
  maine: 'ME',
  maryland: 'MD',
  massachusetts: 'MA',
  michigan: 'MI',
  minnesota: 'MN',
  mississippi: 'MS',
  missouri: 'MO',
  montana: 'MT',
  nebraska: 'NE',
  nevada: 'NV',
  'new hampshire': 'NH',
  'new jersey': 'NJ',
  'new mexico': 'NM',
  'new york': 'NY',
  'north carolina': 'NC',
  'north dakota': 'ND',
  ohio: 'OH',
  oklahoma: 'OK',
  oregon: 'OR',
  pennsylvania: 'PA',
  'rhode island': 'RI',
  'south carolina': 'SC',
  'south dakota': 'SD',
  tennessee: 'TN',
  texas: 'TX',
  utah: 'UT',
  vermont: 'VT',
  virginia: 'VA',
  washington: 'WA',
  'west virginia': 'WV',
  wisconsin: 'WI',
  wyoming: 'WY',
  'puerto rico': 'PR',
  guam: 'GU',
  'virgin islands': 'VI',
  'american samoa': 'AS',
  'northern mariana islands': 'MP',
  'armed forces americas': 'AA',
  'armed forces europe': 'AE',
  'armed forces pacific': 'AP',
};

const CA_PROVINCES: Record<string, string> = {
  alberta: 'AB',
  'british columbia': 'BC',
  manitoba: 'MB',
  'new brunswick': 'NB',
  'newfoundland and labrador': 'NL',
  'northwest territories': 'NT',
  'nova scotia': 'NS',
  nunavut: 'NU',
  ontario: 'ON',
  'prince edward island': 'PE',
  quebec: 'QC',
  saskatchewan: 'SK',
  yukon: 'YT',
};

// P21 stores two-letter state codes; BigCommerce gives the full name.
export function stateCode(state: string, countryIso2: string): string | null {
  const trimmed = state.trim();

  if (/^[A-Za-z]{2}$/.test(trimmed)) return trimmed.toUpperCase();

  const tables: Record<string, Record<string, string>> = { US: US_STATES, CA: CA_PROVINCES };
  const table = tables[countryIso2];

  if (!table) return trimmed; // Other countries: pass through as entered.

  return table[trimmed.toLowerCase()] ?? null;
}

const fullName = (address: BcAddress) => `${address.first_name} ${address.last_name}`.trim();

// --- Mapping ----------------------------------------------------------------------

const DAY_MS = 24 * 60 * 60 * 1000;

// P21 runs on Pacific time and stores wall-clock times without a zone. A UTC
// timestamp put evening orders on the next day, so dates are sent as Pacific
// local time with no offset, e.g. "2026-12-06T20:45:24".
export const P21_TIME_ZONE = 'America/Los_Angeles';

export function p21LocalDateTime(date: Date, timeZone = P21_TIME_ZONE): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(date)
      .map((part) => [part.type, part.value]),
  );

  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
}

export function mapBcOrderToP21(bundle: BcOrderBundle, options: MappingOptions): MappingResult {
  const { order, products, shippingAddresses } = bundle;
  const issues: string[] = [];
  const now = options.now ?? new Date();

  // Ship-to: exactly one shipping address is supported.
  if (shippingAddresses.length === 0) {
    issues.push('Order has no shipping address');
  } else if (shippingAddresses.length > 1) {
    issues.push(`Order ships to ${shippingAddresses.length} addresses; only one is supported`);
  }

  const ship = shippingAddresses[0] ?? { ...order.billing_address, id: 0 };
  const billing = order.billing_address;
  const state = stateCode(ship.state, ship.country_iso2);

  if (state === null) {
    issues.push(`Unrecognised state "${ship.state}" for ${ship.country_iso2}`);
  }

  // Lines.
  let linesTotalCents = 0;

  const lines = products.map((product, index): P21OrderLineSpec => {
    const label = `Line ${index + 1} (${product.name})`;
    const itemId = product.sku.trim();

    if (!itemId) issues.push(`${label} has no SKU`);
    if (product.type !== 'physical') issues.push(`${label} is a ${product.type} product`);

    if (!Number.isInteger(product.quantity) || product.quantity <= 0) {
      issues.push(`${label} has an invalid quantity (${product.quantity})`);
    }

    const totalCents = toUnits(product.total_ex_tax, 2);
    // qty × unit price, computed in 1/10000ths then rounded to cents.
    const computedCents = Math.round((product.quantity * toUnits(product.price_ex_tax, 4)) / 100);

    if (computedCents !== totalCents) {
      issues.push(
        `${label}: ${product.quantity} × ${product.price_ex_tax} = ${formatUnits(computedCents, 2)}, ` +
          `but BigCommerce line total is ${product.total_ex_tax}`,
      );
    }

    linesTotalCents += totalCents;

    return {
      lineNo: index + 1,
      itemId,
      quantity: product.quantity,
      unitPrice: formatUnitPrice(product.price_ex_tax),
      extendedPrice: formatUnits(totalCents, 2),
    };
  });

  if (lines.length === 0) issues.push('Order has no product lines');

  // Totals must match excluding tax, freight and discounts.
  const subtotalCents = toUnits(order.subtotal_ex_tax, 2);
  const totalsMatch = subtotalCents === linesTotalCents;

  if (!totalsMatch) {
    issues.push(
      `Line total ${formatUnits(linesTotalCents, 2)} does not match BigCommerce subtotal ${formatUnits(subtotalCents, 2)}`,
    );
  }

  const contactSource = fullName(ship) ? ship : billing;
  const contactName = fullName(contactSource);

  return {
    order: {
      customerId: options.customerId,
      companyId: options.companyId ?? 'GITS',
      locationId: options.locationId ?? 1,
      sourceLocationId: options.locationId ?? 1,
      taker: options.taker,
      poNo: String(order.id),
      orderDate: p21LocalDateTime(now),
      requestedDate: p21LocalDateTime(new Date(now.getTime() + 7 * DAY_MS)),
      shipTo: {
        shipToId: options.customerId,
        name: ship.company.trim() || contactName,
        address1: ship.street_1.trim(),
        address2: ship.street_2.trim(),
        city: ship.city.trim(),
        state: state ?? ship.state.trim(),
        zipCode: ship.zip.trim(),
        country: ship.country_iso2.trim(),
        phone: (ship.phone || billing.phone).trim(),
        email: (ship.email || billing.email).trim(),
      },
      placedByName: contactName,
      contact: {
        firstName: contactSource.first_name.trim(),
        lastName: contactSource.last_name.trim(),
        phone: (ship.phone || billing.phone).trim(),
        email: (ship.email || billing.email).trim(),
      },
      lines,
    },
    issues,
    totals: {
      bcSubtotal: formatUnits(subtotalCents, 2),
      linesTotal: formatUnits(linesTotalCents, 2),
      match: totalsMatch,
    },
  };
}
