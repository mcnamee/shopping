/**
 * Importer state in the household partition (D-133): the daily import counter and the
 * short-lived allow-list of image addresses a recent import returned (so the image proxy is
 * never an open proxy). Both rows carry a DynamoDB `ttl`; image age is also checked on read
 * because TTL deletion is lazy.
 */
import { createHash } from 'node:crypto';
import { keys } from '@trolley/core';
import { ConditionFailed, type Db } from '../../db';

/** Imports per household per local day. */
export const IMPORT_DAILY_LIMIT = 30;
/** How long an imported image address stays fetchable. */
export const IMPORT_IMAGE_TTL_MS = 30 * 60 * 1000;
const COUNTER_TTL_SECONDS = 3 * 24 * 60 * 60;

export const urlHash = (url: string): string => createHash('sha256').update(url).digest('hex');

export class ImportStore {
  constructor(private readonly db: Db) {}

  /** Count one import for the local `day`; false (nothing counted) when the limit is used. */
  async consumeRun(hh: string, day: string, nowMs: number): Promise<boolean> {
    try {
      await this.db.update(
        { pk: keys.householdPk(hh), sk: keys.recipeImportRunsSk(day) },
        'SET runs = if_not_exists(runs, :zero) + :one, #ttl = :ttl, entity = :entity',
        {
          condition: 'attribute_not_exists(runs) OR runs < :max',
          names: { '#ttl': 'ttl' },
          values: {
            ':zero': 0,
            ':one': 1,
            ':max': IMPORT_DAILY_LIMIT,
            ':ttl': Math.floor(nowMs / 1000) + COUNTER_TTL_SECONDS,
            ':entity': 'RecipeImportRuns',
          },
        },
      );
      return true;
    } catch (err) {
      if (err instanceof ConditionFailed) return false;
      throw err;
    }
  }

  async allowImage(hh: string, url: string, nowMs: number): Promise<void> {
    await this.db.put({
      pk: keys.householdPk(hh),
      sk: keys.recipeImportImageSk(urlHash(url)),
      entity: 'RecipeImportImage',
      url,
      expiresAt: nowMs + IMPORT_IMAGE_TTL_MS,
      ttl: Math.floor((nowMs + IMPORT_IMAGE_TTL_MS) / 1000) + 3600,
    });
  }

  /** True only for an address this household's recent import returned. */
  async imageAllowed(hh: string, url: string, nowMs: number): Promise<boolean> {
    const row = await this.db.get({
      pk: keys.householdPk(hh),
      sk: keys.recipeImportImageSk(urlHash(url)),
    });
    return !!row && row.url === url && typeof row.expiresAt === 'number' && row.expiresAt > nowMs;
  }
}
