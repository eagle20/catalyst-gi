/**
 * Lists, or registers, the BigCommerce webhook that enters orders in P21.
 *
 *   npx dotenv -e .env.local -- npx tsx scripts/bc-order-webhook.ts                 # list
 *   npx dotenv -e .env.local -- npx tsx scripts/bc-order-webhook.ts --register <https://site>
 *
 * Registers scope store/order/statusUpdated -> <site>/api/webhooks/bigcommerce/orders,
 * sending BIGCOMMERCE_ORDER_WEBHOOK_SECRET in the x-webhook-secret header.
 * Needs a BIGCOMMERCE_ACCESS_TOKEN with Orders scope.
 */
/* eslint-disable no-console */
const SCOPE = 'store/order/statusUpdated';
const PATH = '/api/webhooks/bigcommerce/orders';

async function bc(path: string, init: RequestInit = {}): Promise<unknown> {
  const storeHash = process.env.BIGCOMMERCE_STORE_HASH;
  const token = process.env.BIGCOMMERCE_ACCESS_TOKEN;

  if (!storeHash || !token)
    throw new Error('BIGCOMMERCE_STORE_HASH / BIGCOMMERCE_ACCESS_TOKEN not set');

  const response = await fetch(`https://api.bigcommerce.com/stores/${storeHash}/v3${path}`, {
    ...init,
    headers: {
      'X-Auth-Token': token,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
  });
  const body = await response.text();

  if (!response.ok) throw new Error(`BigCommerce ${path}: ${response.status} ${body}`);

  return body ? JSON.parse(body) : null;
}

async function main() {
  const args = process.argv.slice(2);
  const registerIndex = args.indexOf('--register');

  if (registerIndex >= 0) {
    const site = args[registerIndex + 1]?.replace(/\/+$/, '');
    const secret = process.env.BIGCOMMERCE_ORDER_WEBHOOK_SECRET;

    if (!site?.startsWith('https://')) throw new Error('Usage: --register https://<site>');
    if (!secret) throw new Error('BIGCOMMERCE_ORDER_WEBHOOK_SECRET is not set');

    const created = await bc('/hooks', {
      method: 'POST',
      body: JSON.stringify({
        scope: SCOPE,
        destination: `${site}${PATH}`,
        is_active: true,
        headers: { 'x-webhook-secret': secret },
      }),
    });

    console.log('Registered:', JSON.stringify(created, null, 2));
  }

  const hooks = await bc('/hooks');

  console.log('Webhooks on the store:', JSON.stringify(hooks, null, 2));
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
