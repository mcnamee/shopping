import { specialBuyTtl, type SpecialBuysResponse } from '@trolley/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { setup, T0, type Harness } from '../test/harness';

let h: Harness;
beforeEach(() => {
  h = setup();
});

// Harness clock: Sun 22 Nov 2026, 2 pm in Canberra.
const campaign = (onSaleDate: string, extra: Record<string, unknown> = {}) => ({
  pk: 'SPECIALBUYS#current',
  sk: onSaleDate,
  entity: 'SpecialBuy',
  onSaleDate,
  title: `Special Buys ${onSaleDate}`,
  imageUrl: `https://dm.apac.cms.aldi.cx/is/image/aldiprodapac/${onSaleDate}?wid=720`,
  url: `https://www.aldi.com.au/special-buys/${onSaleDate}`,
  fetchedAt: new Date(T0).toISOString(),
  ttl: specialBuyTtl(onSaleDate),
  ...extra,
});
const seed = (...items: Array<Record<string, unknown>>) =>
  Promise.all(items.map((i) => h.db.put(i)));
const get = () => h.call<SpecialBuysResponse>('GET /api/special-buys');

describe('GET /api/special-buys', () => {
  it('requires sign-in', async () => {
    expect((await h.call('GET /api/special-buys', { hh: null })).status).toBe(401);
  });

  it('is empty when nothing has been scraped', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body.campaigns).toEqual([]);
  });

  it('lists on sale now first (newest first), then upcoming by date', async () => {
    await seed(
      campaign('2026-11-28'),
      campaign('2026-11-18'),
      campaign('2026-11-22'),
      campaign('2026-12-02'),
      campaign('2026-11-25'),
    );
    const res = await get();
    expect(res.body.campaigns.map((c) => [c.onSaleDate, c.onSale])).toEqual([
      ['2026-11-22', true],
      ['2026-11-18', true],
      ['2026-11-25', false],
      ['2026-11-28', false],
      ['2026-12-02', false],
    ]);
    expect(res.body.campaigns[0]).toEqual({
      onSaleDate: '2026-11-22',
      title: 'Special Buys 2026-11-22',
      imageUrl: 'https://dm.apac.cms.aldi.cx/is/image/aldiprodapac/2026-11-22?wid=720',
      url: 'https://www.aldi.com.au/special-buys/2026-11-22',
      onSale: true,
    });
  });

  it('hides campaigns more than 7 days past their on-sale date, keeps day 7', async () => {
    await seed(campaign('2026-11-14'), campaign('2026-11-15'), campaign('2026-11-10'));
    expect((await get()).body.campaigns.map((c) => c.onSaleDate)).toEqual(['2026-11-15']);
  });

  it('skips malformed items and links or images off ALDI', async () => {
    await seed(
      campaign('2026-11-22'),
      campaign('2026-11-25', { url: 'https://evil.example.com/special-buys/2026-11-25' }),
      campaign('2026-11-28', { imageUrl: 'http://dm.apac.cms.aldi.cx/x' }),
      campaign('2026-12-02', { title: '' }),
    );
    expect((await get()).body.campaigns.map((c) => c.onSaleDate)).toEqual(['2026-11-22']);
  });

  it('does not expose storage attributes', async () => {
    await seed(campaign('2026-11-22'));
    const json = JSON.stringify((await get()).body);
    expect(json).not.toMatch(/SPECIALBUYS|ttl|fetchedAt|"pk"/);
  });
});
