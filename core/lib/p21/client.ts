import { z } from 'zod';

// Prophet 21 (Epicor) middleware client, following the calls the B2B portal
// already uses in production: token login, sales orders (XML), the Entity API
// and the OData ERP views.

interface P21Config {
  baseUrl: string; // e.g. https://gitool.epicordistribution.com/api
  username: string;
  password: string;
}

function getConfig(): P21Config {
  // Same P21 login the contact form already uses; P21_API_* can override it.
  const baseUrl = process.env.P21_API_BASE_URL ?? process.env.CONTACT_API_BASE_URL;
  const username = process.env.P21_API_USERNAME ?? process.env.CONTACT_API_USERNAME;
  const password = process.env.P21_API_PASSWORD ?? process.env.CONTACT_API_PASSWORD;

  if (!baseUrl || !username || !password) {
    throw new Error(
      'P21 API is not configured: set P21_API_BASE_URL, P21_API_USERNAME and P21_API_PASSWORD (or the CONTACT_API_* equivalents)',
    );
  }

  return { baseUrl: baseUrl.replace(/\/+$/, ''), username, password };
}

let cachedToken: { value: string; expiresAt: number } | null = null;

const TokenJsonSchema = z.object({
  AccessToken: z.string().min(1),
  ExpiresIn: z.coerce.number().optional(),
});

async function getToken(config: P21Config): Promise<string> {
  // Refresh a minute early so a token never expires mid-request.
  if (cachedToken && Date.now() < cachedToken.expiresAt - 60_000) {
    return cachedToken.value;
  }

  const response = await fetch(`${config.baseUrl}/security/token/v2`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      username: config.username,
      password: config.password,
      grant_type: 'password',
    }),
    cache: 'no-store',
  });

  if (!response.ok) {
    throw new Error(`P21 login failed: ${response.status} ${response.statusText}`);
  }

  const text = await response.text();
  let token: string | undefined;
  let expiresIn = 3600;

  if (text.trimStart().startsWith('<')) {
    token = readXmlTag(text, 'AccessToken');
    expiresIn = Number(readXmlTag(text, 'ExpiresIn')) || expiresIn;
  } else {
    const parsed = TokenJsonSchema.safeParse(JSON.parse(text));

    if (parsed.success) {
      token = parsed.data.AccessToken;
      expiresIn = parsed.data.ExpiresIn ?? expiresIn;
    }
  }

  if (!token) {
    throw new Error('P21 login response did not contain an access token');
  }

  cachedToken = { value: token, expiresAt: Date.now() + expiresIn * 1000 };

  return token;
}

async function p21Request(path: string, init: RequestInit = {}): Promise<Response> {
  const config = getConfig();
  const token = await getToken(config);
  const url = path.startsWith('http') ? path : `${config.baseUrl}${path}`;

  const headers = new Headers(init.headers);

  headers.set('Authorization', `Bearer ${token}`);

  return fetch(url, { ...init, headers, cache: 'no-store' });
}

export function readXmlTag(xml: string, tag: string): string | undefined {
  const match = new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(xml);

  return match?.[1];
}

// --- OData ERP views -------------------------------------------------------

const ODataResponseSchema = z.object({ value: z.array(z.record(z.unknown())) });

async function queryView(view: string, filter: string, select?: string[]) {
  const { baseUrl } = getConfig();
  // The views live on the host root, not under /api.
  const host = new URL(baseUrl).origin;
  const params = new URLSearchParams({ $format: 'json', $filter: filter });

  if (select) params.set('$select', select.join(','));

  const response = await p21Request(`${host}/data/erp/views/v1/${view}?${params.toString()}`, {
    headers: { Accept: 'application/json' },
  });

  if (!response.ok) {
    throw new Error(`P21 view ${view} query failed: ${response.status} ${await response.text()}`);
  }

  return ODataResponseSchema.parse(await response.json()).value;
}

const odataString = (value: string) => `'${value.replace(/'/g, "''")}'`;

export interface P21OrderMatch {
  orderNo: string;
  deleted: boolean;
  cancelled: boolean;
}

// Orders for a customer with the given PO number (used to avoid duplicates).
export async function findOrdersByPo(customerId: number, poNo: string): Promise<P21OrderMatch[]> {
  const rows = await queryView(
    'p21_view_oe_hdr',
    `customer_id eq ${customerId} and po_no eq ${odataString(poNo)}`,
    ['order_no', 'po_no', 'delete_flag', 'cancel_flag'],
  );

  return rows.map((row) => ({
    orderNo: String(row.order_no),
    deleted: row.delete_flag === 'Y',
    cancelled: row.cancel_flag === 'Y',
  }));
}

export interface P21Item {
  itemId: string;
  description: string;
}

// Looks up an item by exact item ID (P21 matches case-insensitively). Items
// flagged deleted in P21 count as missing. Uses the item master view: the
// /entity/inventory/{id} route is not available on this P21 server.
export async function findItem(itemId: string): Promise<P21Item | null> {
  const rows = await queryView('p21_view_inv_mast', `item_id eq ${odataString(itemId)}`, [
    'item_id',
    'item_desc',
    'delete_flag',
  ]);

  const row = rows.find((candidate) => candidate.delete_flag !== 'Y');

  if (!row) return null;

  return {
    itemId: typeof row.item_id === 'string' ? row.item_id : itemId,
    description: typeof row.item_desc === 'string' ? row.item_desc : '',
  };
}

// --- Contacts ------------------------------------------------------------------

export interface P21ContactInput {
  // P21 address (customer) the contact belongs to, e.g. 18381 for gitool.com.
  addressId: number;
  firstName: string;
  lastName: string;
  phone: string;
  email: string;
}

// Existing, non-deleted contact under an address with this email (P21 matches
// case-insensitively). Returns the lowest (oldest) contact ID, or null.
export async function findContactByEmail(addressId: number, email: string): Promise<string | null> {
  if (!email.trim()) return null;

  const rows = await queryView(
    'p21_view_contacts',
    `address_id eq ${addressId} and email_address eq ${odataString(email.trim())}`,
    ['id', 'delete_flag'],
  );

  const ids = rows
    .filter((row) => row.delete_flag !== 'Y')
    .map((row) => String(row.id))
    .sort((a, b) => Number(a) - Number(b));

  return ids[0] ?? null;
}

// P21 codes for a contact linked to a customer, as on contacts made in P21.
const CONTACT_TYPE_CUSTOMER = 1203;
const CONTACT_LINK_STATUS_ACTIVE = 704;

// The order import only accepts a contact linked to the order's customer and
// company, so every contact the sync uses carries this link.
const customerLink = (customerId: number, companyId: string) => ({
  ContactLinkId: customerId,
  ContactType: CONTACT_TYPE_CUSTOMER,
  CompanyId: companyId,
  Status: CONTACT_LINK_STATUS_ACTIVE,
});

const ContactLinksSchema = z.object({
  ContactLinks: z
    .object({
      list: z.array(
        z
          .object({
            ContactLinkId: z.coerce.number(),
            ContactType: z.coerce.number(),
            CompanyId: z.string(),
          })
          .passthrough(),
      ),
    })
    .nullable(),
});

// Links an existing contact to the customer if it is not linked already.
export async function ensureContactLinkedToCustomer(
  contactId: string,
  customerId: number,
  companyId: string,
): Promise<'linked' | 'already-linked'> {
  const path = `/entity/contacts/${encodeURIComponent(contactId)}`;
  const response = await p21Request(`${path}?extendedproperties=ContactLinks`, {
    headers: { Accept: 'application/json' },
  });

  if (!response.ok) {
    throw new Error(`P21 contact ${contactId} lookup failed: ${response.status}`);
  }

  const contact: unknown = await response.json();
  const links = ContactLinksSchema.parse(contact).ContactLinks?.list ?? [];
  const linked = links.some(
    (link) =>
      link.ContactLinkId === customerId &&
      link.ContactType === CONTACT_TYPE_CUSTOMER &&
      link.CompanyId.toUpperCase() === companyId.toUpperCase(),
  );

  if (linked) return 'already-linked';

  const update = await p21Request(path, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      ...z.record(z.unknown()).parse(contact),
      ContactLinks: { list: [...links, customerLink(customerId, companyId)] },
    }),
  });

  if (!update.ok) {
    throw new Error(
      `P21 contact ${contactId} link failed: ${update.status} ${(await update.text()).slice(0, 1000)}`,
    );
  }

  return 'linked';
}

// Creates a contact linked to the customer through the Entity API and returns its ID.
export async function createContact(input: P21ContactInput, companyId: string): Promise<string> {
  const response = await p21Request('/entity/contacts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      AddressId: input.addressId,
      FirstName: input.firstName,
      LastName: input.lastName,
      DirectPhone: input.phone,
      EmailAddress: input.email,
      ContactLinks: { list: [customerLink(input.addressId, companyId)] },
    }),
  });

  const body = await response.text();

  if (!response.ok) {
    throw new Error(`P21 contact create failed: ${response.status} ${body.slice(0, 1000)}`);
  }

  const idMatch = /"Id"\s*:\s*"?(\d+)"?/.exec(body) ?? /<Id>(\d+)<\/Id>/.exec(body);
  const id = idMatch?.[1] ?? (await findContactByEmail(input.addressId, input.email));

  if (!id) {
    throw new Error(`P21 contact create returned no ID: ${body.slice(0, 500)}`);
  }

  return id;
}

// --- Sales orders --------------------------------------------------------------

// Creates a sales order from order XML and returns the new P21 order number.
export async function createOrder(orderXml: string): Promise<string> {
  const response = await p21Request('/sales/orders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/xml', Accept: 'application/xml' },
    body: orderXml,
  });

  const body = await response.text();

  if (!response.ok) {
    throw new Error(`P21 order create failed: ${response.status} ${body}`);
  }

  const orderNo = readXmlTag(body, 'OrderNo');

  if (!orderNo) {
    throw new Error(`P21 order create returned no order number: ${body.slice(0, 500)}`);
  }

  return orderNo;
}

export interface P21OrderLine {
  itemId: string;
  qtyOrdered: number;
  unitPrice: number;
  extendedPrice: number;
}

// Reads back an order's lines (used to verify totals after creating it).
export async function getOrderLines(orderNo: string): Promise<P21OrderLine[]> {
  const response = await p21Request(
    `/sales/orders/${encodeURIComponent(orderNo)}?extendedproperties=Lines`,
    { headers: { Accept: 'application/xml' } },
  );

  if (!response.ok) {
    throw new Error(
      `P21 order ${orderNo} lookup failed: ${response.status} ${response.statusText}`,
    );
  }

  const body = await response.text();

  return Array.from(body.matchAll(/<OrderLine>([\s\S]*?)<\/OrderLine>/g), ([, line = '']) => ({
    itemId: readXmlTag(line, 'ItemId') ?? '',
    qtyOrdered: Number(readXmlTag(line, 'QtyOrdered') ?? readXmlTag(line, 'UnitQuantity') ?? 0),
    unitPrice: Number(readXmlTag(line, 'UnitPrice') ?? 0),
    extendedPrice: Number(readXmlTag(line, 'ExtendedPrice') ?? 0),
  }));
}
