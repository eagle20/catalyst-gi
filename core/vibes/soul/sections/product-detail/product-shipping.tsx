import { Truck } from 'lucide-react';

// GI: shipping message under the price and stock status. `flatRateLabel` is the
// formatted amount (storefront currency), e.g. "$15.00".
export type ProductShippingMessage = { kind: 'free' } | { kind: 'flat'; flatRateLabel: string };

export function ProductShipping({ shipping }: { shipping: ProductShippingMessage | null }) {
  if (!shipping) return null;

  if (shipping.kind === 'free') {
    return (
      <p className="mt-2 flex items-center gap-2 text-sm font-semibold text-green-700">
        <Truck aria-hidden="true" className="shrink-0" size={20} />
        <span>FREE Shipping</span>
      </p>
    );
  }

  return (
    <p className="mt-2 flex items-center gap-2 text-sm font-semibold text-foreground">
      <Truck aria-hidden="true" className="shrink-0" size={20} />
      {/* BigCommerce charges a product's fixed shipping price for each unit ordered. */}
      <span>{shipping.flatRateLabel} Flat-Rate Shipping per unit</span>
    </p>
  );
}
