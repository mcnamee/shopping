import { describe, expect, it } from 'vitest';
import { estimateLineCents, estimateListTotal, type EstimateItem } from './list-total';
import type { UnitType } from './product';

function item(o: {
  qty: number;
  unit: UnitType;
  price?: number | null;
  unitType?: UnitType;
  packSize?: string | null;
  id?: string;
  ticked?: boolean;
  text?: boolean;
  snapshotPrice?: number;
}): EstimateItem {
  return {
    kind: o.text ? 'text' : undefined,
    qty: o.qty,
    unit: o.unit,
    ticked: o.ticked ?? false,
    product: {
      productId: o.id ?? '1234567890',
      name: 'X',
      packSize: o.packSize ?? null,
      unitType: o.unitType ?? o.unit,
      priceCents: o.snapshotPrice,
    },
    currentPriceCents: o.price,
  };
}

describe('estimateLineCents', () => {
  it('each and pack: qty x price', () => {
    expect(estimateLineCents(item({ qty: 3, unit: 'each', price: 129 }))).toBe(387);
    expect(estimateLineCents(item({ qty: 2, unit: 'pack', price: 450 }))).toBe(900);
  });
  it('kg and L products priced per unit: qty x price', () => {
    expect(estimateLineCents(item({ qty: 1.5, unit: 'kg', price: 399, packSize: 'per kg' }))).toBe(
      599,
    );
    expect(estimateLineCents(item({ qty: 2, unit: 'L', price: 150 }))).toBe(300);
  });
  it('g and mL convert to kg / L for per-kg / L products', () => {
    expect(estimateLineCents(item({ qty: 500, unit: 'g', unitType: 'kg', price: 400 }))).toBe(200);
    expect(estimateLineCents(item({ qty: 250, unit: 'mL', unitType: 'L', price: 300 }))).toBe(75);
  });
  it('weight on a pack-priced product rounds packs up', () => {
    const base = { unit: 'g', unitType: 'pack', packSize: '500g', price: 350 } as const;
    expect(estimateLineCents(item({ qty: 1200, ...base }))).toBe(1050);
    expect(estimateLineCents(item({ qty: 500, ...base }))).toBe(350);
    expect(
      estimateLineCents(
        item({ qty: 1, unit: 'kg', unitType: 'pack', packSize: '500 g', price: 350 }),
      ),
    ).toBe(700);
    expect(
      estimateLineCents(
        item({ qty: 750, unit: 'mL', unitType: 'pack', packSize: '2 L', price: 500 }),
      ),
    ).toBe(500);
  });
  it('multipack sizes count every item', () => {
    expect(
      estimateLineCents(
        item({ qty: 700, unit: 'g', unitType: 'pack', packSize: '6 x 100g', price: 500 }),
      ),
    ).toBe(1000);
  });
  it('unparsable or mismatched pack size is 1 x price', () => {
    expect(
      estimateLineCents(
        item({ qty: 900, unit: 'g', unitType: 'pack', packSize: 'family', price: 500 }),
      ),
    ).toBe(500);
    expect(
      estimateLineCents(
        item({ qty: 2, unit: 'L', unitType: 'pack', packSize: '500g', price: 500 }),
      ),
    ).toBe(500);
  });
  it('is null without a price, for text lines and custom products', () => {
    expect(estimateLineCents(item({ qty: 1, unit: 'each' }))).toBeNull();
    expect(estimateLineCents(item({ qty: 1, unit: 'each', price: null }))).toBeNull();
    expect(estimateLineCents(item({ qty: 1, unit: 'each', price: 100, text: true }))).toBeNull();
    expect(
      estimateLineCents(item({ qty: 1, unit: 'each', price: 100, id: 'custom-abc' })),
    ).toBeNull();
  });
  it('prefers the current price, falls back to the snapshot price', () => {
    expect(estimateLineCents(item({ qty: 1, unit: 'each', price: 200, snapshotPrice: 100 }))).toBe(
      200,
    );
    expect(estimateLineCents(item({ qty: 2, unit: 'each', snapshotPrice: 100 }))).toBe(200);
  });
  it('rounds to whole cents', () => {
    expect(estimateLineCents(item({ qty: 0.35, unit: 'kg', price: 333 }))).toBe(117);
  });
});

describe('estimateListTotal', () => {
  it('totals priced lines and lists unpriced ones', () => {
    const items = [
      item({ qty: 2, unit: 'each', price: 250, ticked: true }),
      item({ qty: 1, unit: 'pack', price: 1000 }),
      item({ qty: 1, unit: 'each', text: true }),
      item({ qty: 1, unit: 'each' }),
    ];
    const r = estimateListTotal(items);
    expect(r).toMatchObject({ totalCents: 1500, pricedCount: 2 });
    expect(r.unpriced).toHaveLength(2);
  });
  it('handles an empty list', () => {
    expect(estimateListTotal([])).toEqual({
      totalCents: 0,
      pricedCount: 0,
      unpriced: [],
    });
  });
});
