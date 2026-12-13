/**
 * GET /api/special-buys (JWT): ALDI's current and upcoming Special Buys campaigns (D-134),
 * scraped on a GitHub runner into SPECIALBUYS#current items. On sale now first, then
 * upcoming by date; campaigns more than 7 days past their on-sale date are hidden (the item
 * TTL is a week later still). Not household data: the same list for everyone.
 */
import {
  SPECIAL_BUYS_PK,
  selectSpecialBuys,
  storeToday,
  type SpecialBuysResponse,
} from '@trolley/core';
import type { Db } from '../db';
import { json } from '../http';
import type { RouteTable } from '../router';

export interface SpecialBuysDeps {
  load(): Promise<unknown[]>;
  now: () => Date;
}

export const specialBuysLoader = (db: Db) => () => db.queryAll(SPECIAL_BUYS_PK);

export function createSpecialBuysRoutes(getDeps: () => SpecialBuysDeps): RouteTable {
  return {
    'GET /api/special-buys': {
      auth: true,
      handler: async () => {
        const deps = getDeps();
        const campaigns = selectSpecialBuys(await deps.load(), storeToday(deps.now()));
        return json(200, { campaigns } satisfies SpecialBuysResponse);
      },
    },
  };
}
