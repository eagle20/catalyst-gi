import { z } from 'zod';

// BigCommerce REST (v2 orders) data needed to build a P21 order. Money values
// come back as decimal strings ("12.3400"); they are kept as strings here and
// converted to cents in map.ts so no floating-point rounding creeps in.

const AddressSchema = z.object({
  first_name: z.string().default(''),
  last_name: z.string().default(''),
  company: z.string().default(''),
  street_1: z.string().default(''),
  street_2: z.string().default(''),
  city: z.string().default(''),
  state: z.string().default(''),
  zip: z.string().default(''),
  country: z.string().default(''),
  country_iso2: z.string().default(''),
  phone: z.string().default(''),
  email: z.string().default(''),
});

export const BcOrderSchema = z.object({
  id: z.number(),
  status: z.string(),
  status_id: z.number(),
  currency_code: z.string().default(''),
  subtotal_ex_tax: z.string(),
  billing_address: AddressSchema,
});

export const BcOrderProductSchema = z.object({
  id: z.number(),
  name: z.string(),
  sku: z.string().default(''),
  type: z.string().default('physical'),
  quantity: z.number(),
  price_ex_tax: z.string(),
  total_ex_tax: z.string(),
});

export const BcShippingAddressSchema = AddressSchema.extend({ id: z.number() });

export type BcAddress = z.infer<typeof AddressSchema>;
export type BcOrder = z.infer<typeof BcOrderSchema>;
export type BcOrderProduct = z.infer<typeof BcOrderProductSchema>;
export type BcShippingAddress = z.infer<typeof BcShippingAddressSchema>;

export interface BcOrderBundle {
  order: BcOrder;
  products: BcOrderProduct[];
  shippingAddresses: BcShippingAddress[];
}

async function bigcommerceV2(path: string, attempt = 1): Promise<unknown> {
  const storeHash = process.env.BIGCOMMERCE_STORE_HASH;
  const token = process.env.BIGCOMMERCE_ACCESS_TOKEN;

  if (!storeHash || !token) {
    throw new Error('BIGCOMMERCE_STORE_HASH and BIGCOMMERCE_ACCESS_TOKEN must be set');
  }

  const response = await fetch(`https://api.bigcommerce.com/stores/${storeHash}/v2${path}`, {
    headers: { 'X-Auth-Token': token, Accept: 'application/json' },
    cache: 'no-store',
  });

  // Rate limited: wait out the window BigCommerce reports, then retry.
  if (response.status === 429 && attempt <= 5) {
    const waitMs = Number(response.headers.get('X-Rate-Limit-Time-Reset-Ms')) || 2000;

    await new Promise((resolve) => setTimeout(resolve, waitMs + 250));

    return bigcommerceV2(path, attempt + 1);
  }

  // v2 returns 204 for empty collections.
  if (response.status === 204) return [];

  if (!response.ok) {
    throw new Error(`BigCommerce GET ${path}: ${response.status} ${await response.text()}`);
  }

  return response.json();
}

export async function getBcOrder(orderId: number): Promise<BcOrderBundle> {
  const [order, products, shippingAddresses] = await Promise.all([
    bigcommerceV2(`/orders/${orderId}`),
    bigcommerceV2(`/orders/${orderId}/products?limit=250`),
    bigcommerceV2(`/orders/${orderId}/shipping_addresses`),
  ]);

  return {
    order: BcOrderSchema.parse(order),
    products: z.array(BcOrderProductSchema).parse(products),
    shippingAddresses: z.array(BcShippingAddressSchema).parse(shippingAddresses),
  };
}

const BcOrderSummarySchema = z.object({ id: z.number(), status_id: z.number() });

// IDs of orders with the given status, modified since `since`, oldest first.
export async function listBcOrderIds(statusId: number, since: Date): Promise<number[]> {
  const ids: number[] = [];

  for (let page = 1; page <= 20; page += 1) {
    const params = new URLSearchParams({
      status_id: String(statusId),
      min_date_modified: since.toISOString(),
      sort: 'id:asc',
      limit: '250',
      page: String(page),
    });
    // Pages are fetched in order until a short page comes back.
    // eslint-disable-next-line no-await-in-loop
    const body = await bigcommerceV2(`/orders?${params.toString()}`);
    const rows = z.array(BcOrderSummarySchema).parse(body);

    ids.push(...rows.map((row) => row.id));

    if (rows.length < 250) break;
  }

  return ids;
}
