/**
 * Meal-plan calendar feed (D-129 to D-131).
 *
 * SPA (Cognito JWT):
 *   GET    /api/calendar-feed   -> { exists, createdAt, lastFetchedAt }
 *   POST   /api/calendar-feed   create or regenerate -> 201 { url, webcalUrl, feed } (shown once)
 *   DELETE /api/calendar-feed   turn off (204, idempotent)
 * Calendar apps (public at the gateway, the secret in the path is the credential):
 *   GET /cal/{secret}.ics       text/calendar; unknown or revoked is a plain 404
 * Logs carry the feed id and outcome only, never the secret.
 */
import { buildMealPlanIcs, icsWindow, storeToday } from '@trolley/core';
import { errors, json, type HttpResult } from '../http';
import { newId, newSecret, sha256 } from '../oauth/crypto';
import type { OAuthStore } from '../oauth/store';
import type { PlanRuleStore } from '../plan/rules-store';
import type { PlanStore } from '../plan/store';
import type { RecipeStore } from '../recipes/store';
import type { PublicRequest, RouteTable } from '../router';
import { feedStatus, type CalendarFeedStore } from './store';

export interface CalendarDeps {
  feeds: CalendarFeedStore;
  /** Fixed-window rate counters live with the OAuth store. */
  limiter: Pick<OAuthStore, 'consume'>;
  plan: PlanStore;
  rules: PlanRuleStore;
  recipes: Pick<RecipeStore, 'summaries'>;
  origin: string;
  now: () => Date;
  log?: (entry: Record<string, unknown>) => void;
}

export const FEED_PER_HOUR = 60;
export const FEED_MAX_AGE_SECONDS = 900;
const SECRET_FORMAT = /^cal_[A-Za-z0-9_-]{43,128}$/;

export function createCalendarRoutes(getDeps: () => CalendarDeps): RouteTable {
  const log = (entry: Record<string, unknown>) => {
    (getDeps().log ?? ((e) => console.log(JSON.stringify(e))))({ area: 'calendar', ...entry });
  };

  async function status(req: { household: { householdId: string } }): Promise<HttpResult> {
    return json(200, feedStatus(await getDeps().feeds.get(req.household.householdId)));
  }

  async function create(req: { household: { householdId: string } }): Promise<HttpResult> {
    const { feeds, origin, now } = getDeps();
    const hh = req.household.householdId;
    const secret = `cal_${newSecret()}`;
    const feedId = newId();
    await feeds.replace(hh, feedId, sha256(secret), now().getTime());
    log({ event: 'feed_created', feedId });
    const url = `${origin}/cal/${secret}.ics`;
    return json(201, {
      url,
      webcalUrl: url.replace(/^https:/, 'webcal:'),
      feed: feedStatus(await feeds.get(hh)),
    });
  }

  async function revoke(req: { household: { householdId: string } }): Promise<HttpResult> {
    await getDeps().feeds.revoke(req.household.householdId);
    log({ event: 'feed_revoked' });
    return { statusCode: 204, headers: { 'cache-control': 'no-store' } };
  }

  async function serve(req: PublicRequest): Promise<HttpResult> {
    const { feeds, limiter, plan, rules, recipes, origin, now } = getDeps();
    const file = req.event.pathParameters?.file ?? '';
    const presented = file.endsWith('.ics') ? file.slice(0, -4) : '';
    if (!SECRET_FORMAT.test(presented)) return errors.notFound();
    const rec = await feeds.findByHash(sha256(presented));
    if (!rec) {
      log({ event: 'feed_unknown' });
      return errors.notFound();
    }
    const nowMs = now().getTime();
    if (!(await limiter.consume('CALFEED', rec.feedId, 3_600_000, FEED_PER_HOUR, nowMs))) {
      log({ event: 'feed_rate_limited', feedId: rec.feedId });
      return {
        ...errors.rateLimited('Too many requests. Try again later.'),
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'retry-after': '3600',
        },
      };
    }
    await feeds.touch(rec, nowMs);
    const hh = rec.householdId;
    const { from, to } = icsWindow(storeToday(now()));
    const [entries, occurrences, summaries] = await Promise.all([
      plan.range(hh, from, to),
      rules.occurrences(hh, from, to),
      recipes.summaries(hh),
    ]);
    const body = buildMealPlanIcs({
      origin,
      now: now(),
      entries,
      occurrences,
      recipeTitles: new Map(summaries.map((r) => [r.id, r.title])),
    });
    log({ event: 'feed_served', feedId: rec.feedId, events: entries.length + occurrences.length });
    return {
      statusCode: 200,
      headers: {
        'content-type': 'text/calendar; charset=utf-8',
        'cache-control': `private, max-age=${FEED_MAX_AGE_SECONDS}`,
      },
      body,
    };
  }

  return {
    'GET /api/calendar-feed': { auth: true, handler: status },
    'POST /api/calendar-feed': { auth: true, handler: create },
    'DELETE /api/calendar-feed': { auth: true, handler: revoke },
    'GET /cal/{file}': { auth: false, handler: serve },
    'HEAD /cal/{file}': { auth: false, handler: serve },
  };
}
