/**
 * Estimated list total (shop mode header). Pure: prices are catalogue shelf prices in AUD
 * cents, so the result is an estimate (weights are approximate, packs round up).
 */
import type { ListItem } from './lists';
import { isCustomSku, type UnitType } from './product';
import { parsePackSize } from './unit-type';

/** The item fields the estimate reads. `currentPriceCents` comes from the API's catalogue. */
export type EstimateItem = Pick<ListItem, 'qty' | 'unit' | 'ticked' | 'kind'> & {
  product: Pick<ListItem['product'], 'productId' | 'name' | 'packSize' | 'unitType'> & {
    /** Optional snapshot price (AUD cents), used when no current price is available. */
    priceCents?: number | null;
  };
  /** Current catalogue price in AUD cents (per kg / L for loose products); absent or null if unknown. */
  currentPriceCents?: number | null;
};

export interface ListTotalEstimate {
  /** Estimated cost of every priced line, in cents. */
  totalCents: number;
  pricedCount: number;
  /** Free-text lines, custom products and lines without a price. */
  unpriced: EstimateItem[];
}

const BASE: Record<UnitType, { family: 'mass' | 'volume' | 'count'; perBase: number }> = {
  each: { family: 'count', perBase: 1 },
  pack: { family: 'count', perBase: 1 },
  kg: { family: 'mass', perBase: 1000 },
  g: { family: 'mass', perBase: 1 },
  L: { family: 'volume', perBase: 1000 },
  mL: { family: 'volume', perBase: 1 },
};

const PACK_FAMILY = { kg: 'mass', g: 'mass', L: 'volume', mL: 'volume' } as const;
const PACK_PER_BASE = { kg: 1000, g: 1, L: 1000, mL: 1 } as const;

function priceOf(item: EstimateItem): number | null {
  if (item.kind === 'text' || isCustomSku(item.product.productId)) return null;
  const price = item.currentPriceCents ?? item.product.priceCents ?? null;
  return typeof price === 'number' && Number.isFinite(price) && price >= 0 ? price : null;
}

/** Estimated cost of one line in whole cents, or null when it has no usable price. */
export function estimateLineCents(item: EstimateItem): number | null {
  const price = priceOf(item);
  if (price === null) return null;
  const { qty, unit } = item;
  if (unit === 'each' || unit === 'pack') return Math.round(qty * price);

  const want = BASE[unit];
  const sold = item.product.unitType;
  // Priced per kg / L: scale the quantity into the price's unit.
  if ((sold === 'kg' || sold === 'L') && BASE[sold].family === want.family) {
    return Math.round(((qty * want.perBase) / BASE[sold].perBase) * price);
  }
  // Sold by the pack: how many packs cover the quantity.
  const size = parsePackSize(item.product.packSize);
  if (size && size.unit !== 'each' && PACK_FAMILY[size.unit] === want.family) {
    const packBase = size.quantity * (size.count ?? 1) * PACK_PER_BASE[size.unit];
    const packs = Math.max(1, Math.ceil((qty * want.perBase) / packBase - 1e-9));
    return Math.round(packs * price);
  }
  return Math.round(price);
}

export function estimateListTotal(items: readonly EstimateItem[]): ListTotalEstimate {
  let totalCents = 0;
  let pricedCount = 0;
  const unpriced: EstimateItem[] = [];
  for (const item of items) {
    const cents = estimateLineCents(item);
    if (cents === null) {
      unpriced.push(item);
      continue;
    }
    pricedCount += 1;
    totalCents += cents;
  }
  return { totalCents, pricedCount, unpriced };
}
