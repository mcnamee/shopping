import { type CreateCalendarFeedResponse, type CalendarFeedStatus } from '@trolley/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { setup, type Harness } from '../test/harness';
import { FEED_PER_HOUR } from './routes';

let h: Harness;
beforeEach(() => {
  h = setup();
});

// Harness clock: Sun 22 Nov 2026 in Canberra. Window = 8 Nov .. 17 Jan 2027.
const createFeed = (hh = 'home-1') =>
  h.call<CreateCalendarFeedResponse>('POST /api/calendar-feed', { hh });
const fileOf = (url: string) => url.split('/cal/')[1] as string;
const fetchFeed = (file: string) => h.call('GET /cal/{file}', { hh: null, path: { file } });
const events = (raw: string) =>
  raw
    .replace(/\r\n /g, '')
    .split('BEGIN:VEVENT\r\n')
    .slice(1)
    .map((e) => e.split('\r\nEND:VEVENT')[0] as string);

async function recipe(title = 'Lamb curry', hh = 'home-1') {
  const res = await h.call<{ id: string }>('POST /api/recipes', {
    hh,
    body: { title, ingredients: '1 onion' },
  });
  return res.body.id;
}
const entry = (body: Record<string, unknown>, hh = 'home-1') =>
  h.call<{ id: string }>('POST /api/plan', { hh, body });

describe('calendar feed management', () => {
  it('starts with no feed, creates one (secret shown once) and reports status', async () => {
    expect((await h.call<CalendarFeedStatus>('GET /api/calendar-feed')).body).toEqual({
      exists: false,
      createdAt: null,
      lastFetchedAt: null,
    });
    const res = await createFeed();
    expect(res.status).toBe(201);
    expect(res.body.url).toMatch(
      /^https:\/\/trolley\.example\.com\/cal\/cal_[A-Za-z0-9_-]{43}\.ics$/,
    );
    expect(res.body.webcalUrl).toBe(res.body.url.replace('https:', 'webcal:'));
    const status = await h.call<CalendarFeedStatus>('GET /api/calendar-feed');
    expect(status.body).toMatchObject({ exists: true, lastFetchedAt: null });
    expect(status.body.createdAt).toBe(new Date(h.stage3.now()).toISOString());
    expect(JSON.stringify(status.body)).not.toContain('cal_');
  });

  it('requires sign-in', async () => {
    for (const k of [
      'GET /api/calendar-feed',
      'POST /api/calendar-feed',
      'DELETE /api/calendar-feed',
    ]) {
      expect((await h.call(k, { hh: null })).status).toBe(401);
    }
  });

  it('stores only a SHA-256 hash, never the secret', async () => {
    const { body } = await createFeed();
    const secret = fileOf(body.url).replace('.ics', '');
    const rows = JSON.stringify(h.table.all());
    expect(rows).not.toContain(secret);
    expect(rows).toContain('CALFEED#');
  });

  it('regenerate replaces the link: the old one 404s, the new one works', async () => {
    const a = fileOf((await createFeed()).body.url);
    expect((await fetchFeed(a)).status).toBe(200);
    const b = fileOf((await createFeed()).body.url);
    expect(b).not.toBe(a);
    expect((await fetchFeed(a)).status).toBe(404);
    expect((await fetchFeed(b)).status).toBe(200);
    // One lookup row and one listing row remain.
    const feedRows = h.table
      .all()
      .filter((r) => String(r.pk).startsWith('CALFEED#') || r.sk === 'CALFEED');
    expect(feedRows).toHaveLength(2);
  });

  it('revoke deletes the feed (idempotent) and the link 404s', async () => {
    const file = fileOf((await createFeed()).body.url);
    expect((await h.call('DELETE /api/calendar-feed')).status).toBe(204);
    expect((await h.call('DELETE /api/calendar-feed')).status).toBe(204);
    expect((await h.call<CalendarFeedStatus>('GET /api/calendar-feed')).body.exists).toBe(false);
    expect((await fetchFeed(file)).status).toBe(404);
  });

  it('households are isolated: revoking or regenerating one leaves the other', async () => {
    const a = fileOf((await createFeed('home-1')).body.url);
    const b = fileOf((await createFeed('home-2')).body.url);
    await h.call('DELETE /api/calendar-feed', { hh: 'home-1' });
    expect((await fetchFeed(a)).status).toBe(404);
    expect((await fetchFeed(b)).status).toBe(200);
    expect(
      (await h.call<CalendarFeedStatus>('GET /api/calendar-feed', { hh: 'home-1' })).body.exists,
    ).toBe(false);
  });
});

describe('GET /cal/{secret}.ics', () => {
  it('returns text/calendar with the cache header and no auth', async () => {
    const file = fileOf((await createFeed()).body.url);
    const res = await fetchFeed(file);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('text/calendar; charset=utf-8');
    expect(res.headers['cache-control']).toBe('private, max-age=900');
    expect(res.raw.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true);
    expect(res.raw).toContain('X-WR-CALNAME:Trolley meals');
  });

  it('is a 404 (not 401) for unknown, malformed, wrong-suffix and empty secrets', async () => {
    await createFeed();
    const unknown = `cal_${'A'.repeat(43)}.ics`;
    for (const f of [unknown, 'cal_short.ics', 'nope', `${'x'.repeat(47)}.ics`, '.ics', '']) {
      const res = await fetchFeed(f);
      expect(res.status, f).toBe(404);
    }
    const file = fileOf((await createFeed()).body.url);
    expect((await fetchFeed(file.replace('.ics', ''))).status).toBe(404);
  });

  it('serves the window: one-offs, recurring occurrences minus skips, nothing outside', async () => {
    const r = await recipe('Lamb curry, mild');
    await entry({ date: '2026-11-24', meal: 'dinner', kind: 'recipe', recipeId: r, note: 'Spicy' });
    await entry({ date: '2026-11-25', kind: 'text', text: 'Eat out' });
    await entry({ date: '2026-11-07', meal: 'dinner', kind: 'text', text: 'Too old' }); // 15 days back
    await entry({ date: '2026-11-08', meal: 'dinner', kind: 'text', text: 'Oldest' }); // 14 days back
    await entry({ date: '2027-01-17', meal: 'dinner', kind: 'text', text: 'Latest' }); // 8 weeks ahead
    await entry({ date: '2027-01-18', meal: 'dinner', kind: 'text', text: 'Too far' });
    const rule = await h.call<{ id: string }>('POST /api/plan-rules', {
      body: {
        kind: 'text',
        text: 'Pizza',
        meal: 'dinner',
        weekday: 5,
        everyWeeks: 1,
        startDate: '2026-11-27',
      },
    });
    await h.call('PUT /api/plan-rules/{ruleId}/skips/{date}', {
      path: { ruleId: rule.body.id, date: '2026-12-04' },
    });
    const file = fileOf((await createFeed()).body.url);
    const ev = events((await fetchFeed(file)).raw);
    const summaries = ev.map((e) => /SUMMARY:(.*)/.exec(e)?.[1]);
    expect(summaries).toContain('Lamb curry\\, mild');
    expect(summaries).toContain('Eat out');
    expect(summaries).toContain('Oldest');
    expect(summaries).toContain('Latest');
    expect(summaries).not.toContain('Too old');
    expect(summaries).not.toContain('Too far');
    const pizza = ev.filter((e) => e.includes('SUMMARY:Pizza'));
    // Fridays from 27 Nov to 15 Jan (inclusive window ends 17 Jan): 27 Nov, then 11 Dec .. 15 Jan (4 Dec skipped).
    expect(pizza.map((e) => /UID:(.*)/.exec(e)?.[1])).toEqual([
      `${rule.body.id}-2026-11-27@trolley`,
      `${rule.body.id}-2026-12-11@trolley`,
      `${rule.body.id}-2026-12-18@trolley`,
      `${rule.body.id}-2026-12-25@trolley`,
      `${rule.body.id}-2027-01-01@trolley`,
      `${rule.body.id}-2027-01-08@trolley`,
      `${rule.body.id}-2027-01-15@trolley`,
    ]);
    const lamb = ev.find((e) => e.includes('Lamb curry'))!;
    expect(lamb).toContain('DTSTART;TZID=Australia/Sydney:20261124T180000');
    expect(lamb).toContain(`URL:https://trolley.example.com/recipes/${r}`);
    expect(lamb).toContain('DESCRIPTION:Spicy\\n\\nOpen recipe:');
    const eatOut = ev.find((e) => e.includes('Eat out'))!;
    expect(eatOut).toContain('DTSTART;VALUE=DATE:20261125');
  });

  it('shows "Recipe deleted" when the recipe is gone', async () => {
    const r = await recipe();
    await entry({ date: '2026-11-24', meal: 'dinner', kind: 'recipe', recipeId: r });
    await h.call('DELETE /api/recipes/{recipeId}', { path: { recipeId: r } });
    const file = fileOf((await createFeed()).body.url);
    expect((await fetchFeed(file)).raw).toContain('SUMMARY:Recipe deleted');
  });

  it("never includes another household's plan", async () => {
    await entry(
      { date: '2026-11-24', meal: 'dinner', kind: 'text', text: 'Secret stew' },
      'home-2',
    );
    const file = fileOf((await createFeed('home-1')).body.url);
    expect((await fetchFeed(file)).raw).not.toContain('Secret stew');
    const other = fileOf((await createFeed('home-2')).body.url);
    expect((await fetchFeed(other)).raw).toContain('Secret stew');
  });

  it('is rate limited per feed (429 after 60/hour), other feeds unaffected, window resets', async () => {
    const a = fileOf((await createFeed('home-1')).body.url);
    const b = fileOf((await createFeed('home-2')).body.url);
    for (let i = 0; i < FEED_PER_HOUR; i++) expect((await fetchFeed(a)).status).toBe(200);
    const limited = await fetchFeed(a);
    expect(limited.status).toBe(429);
    expect(limited.headers['retry-after']).toBe('3600');
    expect((await fetchFeed(b)).status).toBe(200);
    h.advance(3_600_000);
    expect((await fetchFeed(a)).status).toBe(200);
  });

  it('records last fetched at most every 15 minutes and logs no secret', async () => {
    const file = fileOf((await createFeed()).body.url);
    await fetchFeed(file);
    const first = (await h.call<CalendarFeedStatus>('GET /api/calendar-feed')).body.lastFetchedAt;
    expect(first).toBe(new Date(h.stage3.now()).toISOString());
    h.advance(5 * 60_000);
    await fetchFeed(file);
    expect((await h.call<CalendarFeedStatus>('GET /api/calendar-feed')).body.lastFetchedAt).toBe(
      first,
    );
    h.advance(11 * 60_000);
    await fetchFeed(file);
    expect(
      (await h.call<CalendarFeedStatus>('GET /api/calendar-feed')).body.lastFetchedAt,
    ).not.toBe(first);
    expect(JSON.stringify(h.logs)).not.toContain(file.replace('.ics', ''));
  });
});
