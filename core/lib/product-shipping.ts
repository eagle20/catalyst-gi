import { z } from 'zod';

// GI: the shipping message on product pages, from BigCommerce's own product
// shipping settings (Catalog API is_free_shipping / fixed_cost_shipping_price).
// The Storefront GraphQL API does not expose these fields.

const ShippingFieldsSchema = z.object({
  is_free_shipping: z.boolean().nullish(),
  fixed_cost_shipping_price: z.coerce.number().nullish(),
});

export const CatalogProductShippingSchema = ShippingFieldsSchema.extend({
  variants: z
    .array(ShippingFieldsSchema.extend({ sku: z.string().nullish() }))
    .nullish()
    .transform((variants) => variants ?? []),
});

export type CatalogProductShipping = z.infer<typeof CatalogProductShippingSchema>;

export type ProductShipping = { kind: 'free' } | { kind: 'flat'; amount: number };

// Free shipping wins over a flat rate; with neither there is no message. The
// selected variant's own settings are used when it has them, otherwise the
// product's.
export function resolveProductShipping(
  product: CatalogProductShipping,
  selectedSku?: string | null,
): ProductShipping | null {
  const sku = selectedSku?.trim().toUpperCase();
  const variant = sku
    ? product.variants.find((candidate) => candidate.sku?.trim().toUpperCase() === sku)
    : undefined;

  const isFree = variant?.is_free_shipping ?? product.is_free_shipping ?? false;
  const fixed = variant?.fixed_cost_shipping_price ?? product.fixed_cost_shipping_price ?? 0;

  if (isFree) return { kind: 'free' };

  if (Number.isFinite(fixed) && fixed > 0) return { kind: 'flat', amount: fixed };

  return null;
}
