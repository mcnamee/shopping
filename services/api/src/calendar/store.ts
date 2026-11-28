/**
 * Meal-plan calendar feed link (D-129). One active feed per household, two rows written
 * together in one transaction:
 *   Lookup   CALFEED#<sha256(secret)> / FEED    -> household, feedId (the secret is never stored)
 *   Listing  HH#<hh>                  / CALFEED -> hash, feedId, created, last fetched
 * A request is valid only if both rows exist and agree, so deleting either revokes the link.
 * Regenerating replaces the listing and deletes the old lookup.
 */
import { keys, type CalendarFeedStatus } from '@trolley/core';
import { ConditionFailed, type Db, type DbItem } from '../db';

const LISTING_SK = 'CALFEED';
const LAST_FETCHED_EVERY_MS = 15 * 60 * 1000;

const str = (v: unknown) => (typeof v === 'string' ? v : null);
const num = (v: unknown) => (typeof v === 'number' ? v : null);

const lookupKey = (hash: string) => ({ pk: `CALFEED#${hash}`, sk: 'FEED' });
const listingKey = (hh: string) => ({ pk: keys.householdPk(hh), sk: LISTING_SK });

export interface CalendarFeedRecord {
  householdId: string;
  feedId: string;
  hash: string;
  createdAtMs: number;
  lastFetchedMs: number | null;
}

function toRecord(row: DbItem): CalendarFeedRecord | null {
  const householdId = str(row.householdId);
  const feedId = str(row.feedId);
  const hash = str(row.hash);
  const createdAtMs = num(row.createdAt);
  if (!householdId || !feedId || !hash || createdAtMs === null) return null;
  return { householdId, feedId, hash, createdAtMs, lastFetchedMs: num(row.lastFetchedAt) };
}

export const feedStatus = (r: CalendarFeedRecord | null): CalendarFeedStatus =>
  r
    ? {
        exists: true,
        createdAt: new Date(r.createdAtMs).toISOString(),
        lastFetchedAt: r.lastFetchedMs === null ? null : new Date(r.lastFetchedMs).toISOString(),
      }
    : { exists: false, createdAt: null, lastFetchedAt: null };

export class CalendarFeedStore {
  constructor(private readonly db: Db) {}

  async get(hh: string): Promise<CalendarFeedRecord | null> {
    const row = await this.db.get(listingKey(hh));
    return row ? toRecord(row) : null;
  }

  /** Make (or replace) the household's feed. The previous link stops working at once. */
  async replace(hh: string, feedId: string, hash: string, nowMs: number): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const old = await this.get(hh);
      try {
        await this.db.transact([
          {
            put: {
              ...lookupKey(hash),
              entity: 'CalendarFeedLookup',
              feedId,
              householdId: hh,
            },
            condition: 'attribute_not_exists(pk)',
          },
          {
            put: {
              ...listingKey(hh),
              entity: 'CalendarFeed',
              feedId,
              householdId: hh,
              hash,
              createdAt: nowMs,
            },
            // Lost a race with another regenerate: re-read and go again.
            ...(old
              ? {
                  condition: '#hash = :old',
                  names: { '#hash': 'hash' },
                  values: { ':old': old.hash },
                }
              : { condition: 'attribute_not_exists(pk)' }),
          },
          ...(old ? [{ delete: lookupKey(old.hash) }] : []),
        ]);
        return;
      } catch (err) {
        if (!(err instanceof ConditionFailed) || attempt === 2) throw err;
      }
    }
  }

  /** Delete the feed (idempotent). */
  async revoke(hh: string): Promise<void> {
    const old = await this.get(hh);
    if (!old) return;
    await this.db.transact([{ delete: listingKey(hh) }, { delete: lookupKey(old.hash) }]);
  }

  /** The feed behind a presented secret's hash, or null (unknown, revoked or replaced). */
  async findByHash(hash: string): Promise<CalendarFeedRecord | null> {
    const look = await this.db.get(lookupKey(hash));
    const hh = look ? str(look.householdId) : null;
    if (!hh) return null;
    const rec = await this.get(hh);
    return rec && rec.hash === hash && rec.feedId === str(look?.feedId) ? rec : null;
  }

  /** Record a fetch at most every 15 minutes. */
  async touch(rec: CalendarFeedRecord, nowMs: number): Promise<void> {
    if (rec.lastFetchedMs !== null && nowMs - rec.lastFetchedMs < LAST_FETCHED_EVERY_MS) return;
    try {
      await this.db.update(listingKey(rec.householdId), 'SET lastFetchedAt = :now', {
        condition:
          '#hash = :hash AND (attribute_not_exists(lastFetchedAt) OR lastFetchedAt < :cutoff)',
        names: { '#hash': 'hash' },
        values: { ':now': nowMs, ':cutoff': nowMs - LAST_FETCHED_EVERY_MS, ':hash': rec.hash },
      });
    } catch (err) {
      if (!(err instanceof ConditionFailed)) throw err;
    }
  }
}
