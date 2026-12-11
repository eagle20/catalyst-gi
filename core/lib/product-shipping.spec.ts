import { describe, expect, it } from 'vitest';

import { CatalogProductShippingSchema, resolveProductShipping } from './product-shipping';

const product = (fields: Record<string, unknown>) => CatalogProductShippingSchema.parse(fields);

describe('resolveProductShipping', () => {
  it('shows free shipping', () => {
    expect(
      resolveProductShipping(product({ is_free_shipping: true, fixed_cost_shipping_price: 0 })),
    ).toEqual({ kind: 'free' });
  });

  it('shows the flat rate', () => {
    expect(
      resolveProductShipping(product({ is_free_shipping: false, fixed_cost_shipping_price: 250 })),
    ).toEqual({ kind: 'flat', amount: 250 });
    expect(
      resolveProductShipping(
        product({ is_free_shipping: false, fixed_cost_shipping_price: '15.0000' }),
      ),
    ).toEqual({ kind: 'flat', amount: 15 });
  });

  it('shows nothing without either setting', () => {
    expect(
      resolveProductShipping(product({ is_free_shipping: false, fixed_cost_shipping_price: 0 })),
    ).toBeNull();
    expect(resolveProductShipping(product({}))).toBeNull();
  });

  it('prefers free shipping over a flat rate', () => {
    expect(
      resolveProductShipping(product({ is_free_shipping: true, fixed_cost_shipping_price: 20 })),
    ).toEqual({ kind: 'free' });
  });

  it("uses the selected variant's settings", () => {
    const withVariants = product({
      is_free_shipping: false,
      fixed_cost_shipping_price: 20,
      variants: [
        { sku: 'ABC-1', is_free_shipping: true, fixed_cost_shipping_price: 0 },
        { sku: 'ABC-2', is_free_shipping: false, fixed_cost_shipping_price: 35 },
        { sku: 'ABC-3', is_free_shipping: null, fixed_cost_shipping_price: null },
      ],
    });

    expect(resolveProductShipping(withVariants, 'abc-1')).toEqual({ kind: 'free' });
    expect(resolveProductShipping(withVariants, 'ABC-2')).toEqual({ kind: 'flat', amount: 35 });
    // No override on the variant: the product's setting applies.
    expect(resolveProductShipping(withVariants, 'ABC-3')).toEqual({ kind: 'flat', amount: 20 });
    expect(resolveProductShipping(withVariants, 'OTHER')).toEqual({ kind: 'flat', amount: 20 });
  });
});
