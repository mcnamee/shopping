import ICAL from 'ical.js';
import { describe, expect, it } from 'vitest';
import {
  buildMealPlanIcs,
  escapeIcsText,
  foldIcsLine,
  icsUtcStamp,
  icsWindow,
  VTIMEZONE_LINES,
  type IcsInput,
} from './ics';
import type { PlanOccurrence } from './meal-plan-recurring';

const NOW = new Date('2026-11-28T01:02:03.456Z');
const base = (over: Partial<IcsInput> = {}): IcsInput => ({
  origin: 'https://trolley.example.com',
  now: NOW,
  entries: [],
  occurrences: [],
  recipeTitles: new Map(),
  ...over,
});
const unfold = (s: string) => s.replace(/\r\n /g, '');
const lines = (s: string) => unfold(s).split('\r\n');
const events = (s: string) =>
  unfold(s)
    .split('BEGIN:VEVENT\r\n')
    .slice(1)
    .map((e) => e.split('\r\nEND:VEVENT')[0] as string);

describe('escapeIcsText', () => {
  it('escapes backslash, semicolon, comma and newlines', () => {
    expect(escapeIcsText('a, b; c \\ d\ne\r\nf')).toBe(
      'a\\, b' + String.raw`\;` + ' c \\\\ d\\ne\\nf',
    );
  });
});

describe('foldIcsLine', () => {
  it('leaves short lines alone', () => {
    expect(foldIcsLine('SUMMARY:Pizza')).toEqual(['SUMMARY:Pizza']);
  });
  it('folds at 75 octets with a leading space on continuations', () => {
    const out = foldIcsLine('X:' + 'a'.repeat(200));
    expect(out.every((l) => Buffer.byteLength(l) <= 75)).toBe(true);
    expect(out.slice(1).every((l) => l.startsWith(' '))).toBe(true);
    expect(out.map((l, i) => (i ? l.slice(1) : l)).join('')).toBe('X:' + 'a'.repeat(200));
  });
  it('never splits a multibyte character', () => {
    const text = 'SUMMARY:' + 'café \u{1F35D} '.repeat(30);
    const out = foldIcsLine(text);
    expect(out.every((l) => Buffer.byteLength(l) <= 75)).toBe(true);
    expect(out.map((l, i) => (i ? l.slice(1) : l)).join('')).toBe(text);
    expect(out.join('')).not.toContain('�');
  });
});

describe('buildMealPlanIcs', () => {
  it('has the calendar header, CRLF endings and a trailing CRLF', () => {
    const s = buildMealPlanIcs(base());
    expect(s.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n')).toBe(true);
    expect(s.endsWith('END:VCALENDAR\r\n')).toBe(true);
    expect(s.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
    const l = lines(s);
    expect(l).toContain('X-WR-CALNAME:Trolley meals');
    expect(l).toContain('X-PUBLISHED-TTL:PT1H');
    expect(l).toContain('REFRESH-INTERVAL;VALUE=DURATION:PT1H');
    expect(l).toContain('X-WR-TIMEZONE:Australia/Sydney');
    expect(events(s)).toHaveLength(0);
  });

  it('timed meals use TZID Australia/Sydney at the fixed hours', () => {
    const s = buildMealPlanIcs(
      base({
        entries: [
          { id: 'b', date: '2026-12-01', meal: 'breakfast', kind: 'text', text: 'Toast' },
          { id: 'l', date: '2026-12-01', meal: 'lunch', kind: 'text', text: 'Soup' },
          { id: 'd', date: '2026-12-01', meal: 'dinner', kind: 'text', text: 'Pasta' },
        ],
      }),
    );
    const [b, d, l] = events(s) as [string, string, string];
    // Sorted by date then UID (b, d, l).
    expect(b).toContain('DTSTART;TZID=Australia/Sydney:20261201T070000');
    expect(b).toContain('DTEND;TZID=Australia/Sydney:20261201T080000');
    expect(d).toContain('DTSTART;TZID=Australia/Sydney:20261201T180000');
    expect(d).toContain('DTEND;TZID=Australia/Sydney:20261201T190000');
    expect(l).toContain('DTSTART;TZID=Australia/Sydney:20261201T120000');
    expect(l).toContain('DTEND;TZID=Australia/Sydney:20261201T130000');
    expect(b).toContain('UID:b@trolley');
    expect(b).toContain('DTSTAMP:20261128T010203Z');
  });

  it('entries with no meal are all-day events (DTEND is the next day, across month ends)', () => {
    const s = buildMealPlanIcs(
      base({
        entries: [{ id: 'x', date: '2026-12-31', meal: null, kind: 'text', text: 'Eat out' }],
      }),
    );
    const e = events(s)[0] as string;
    expect(e).toContain('DTSTART;VALUE=DATE:20261231');
    expect(e).toContain('DTEND;VALUE=DATE:20270101');
    expect(e).not.toContain('TZID=Australia/Sydney:20261231');
  });

  it('recipe entries get title, note, link, URL and "Recipe deleted" when the recipe is gone', () => {
    const s = buildMealPlanIcs(
      base({
        entries: [
          {
            id: 'a',
            date: '2026-12-02',
            meal: 'dinner',
            kind: 'recipe',
            recipeId: 'r1',
            note: 'Double, please; extra\nrice',
          },
          { id: 'b', date: '2026-12-03', meal: 'dinner', kind: 'recipe', recipeId: 'gone' },
        ],
        recipeTitles: new Map([['r1', 'Lamb curry, mild; "Mum\'s"']]),
      }),
    );
    const [a, b] = events(s) as [string, string];
    expect(a).toContain('SUMMARY:Lamb curry\\, mild' + String.raw`\;` + ' "Mum\'s"');
    expect(a).toContain(
      'DESCRIPTION:Double\\, please' +
        String.raw`\;` +
        ' extra\\nrice\\n\\nOpen recipe: https://trolley.example.com/recipes/r1',
    );
    expect(a).toContain('URL:https://trolley.example.com/recipes/r1');
    expect(b).toContain('SUMMARY:Recipe deleted');
    expect(b).toContain('DESCRIPTION:Open recipe: https://trolley.example.com/recipes/gone');
  });

  it('text entries have no URL, and a description only when there is a note', () => {
    const s = buildMealPlanIcs(
      base({
        entries: [
          { id: 'a', date: '2026-12-02', meal: 'lunch', kind: 'text', text: 'Leftovers' },
          {
            id: 'b',
            date: '2026-12-03',
            meal: 'lunch',
            kind: 'text',
            text: 'Pie',
            note: 'From the bakery',
          },
        ],
      }),
    );
    const [a, b] = events(s) as [string, string];
    expect(a).not.toContain('DESCRIPTION');
    expect(a).not.toContain('URL:');
    expect(b).toContain('DESCRIPTION:From the bakery');
  });

  it('recurring occurrences get UIDs from rule id and date', () => {
    const occ: PlanOccurrence[] = [
      {
        ruleId: 'rule1',
        recurring: true,
        date: '2026-12-04',
        meal: 'dinner',
        kind: 'text',
        text: 'Pizza',
      },
      {
        ruleId: 'rule1',
        recurring: true,
        date: '2026-12-11',
        meal: 'dinner',
        kind: 'text',
        text: 'Pizza',
      },
    ];
    const s = buildMealPlanIcs(base({ occurrences: occ }));
    const ev = events(s);
    expect(ev).toHaveLength(2);
    expect(ev[0]).toContain('UID:rule1-2026-12-04@trolley');
    expect(ev[1]).toContain('UID:rule1-2026-12-11@trolley');
  });

  it('folds long lines to 75 octets and keeps the output stable between builds', () => {
    const input = base({
      entries: [
        { id: 'a', date: '2026-12-02', meal: 'dinner', kind: 'text', text: 'Long, '.repeat(40) },
      ],
    });
    const s = buildMealPlanIcs(input);
    for (const l of s.split('\r\n')) expect(Buffer.byteLength(l)).toBeLessThanOrEqual(75);
    expect(buildMealPlanIcs(input)).toBe(s);
  });
});

describe('VTIMEZONE (AEDT/AEST)', () => {
  const tz = VTIMEZONE_LINES.join('\n');
  it('declares both observances with the right offsets and rules', () => {
    expect(tz).toContain('TZNAME:AEDT');
    expect(tz).toContain('TZNAME:AEST');
    expect(tz).toContain('RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=1SU');
    expect(tz).toContain('RRULE:FREQ=YEARLY;BYMONTH=4;BYDAY=1SU');
    expect(tz).toMatch(/BEGIN:DAYLIGHT\nTZOFFSETFROM:\+1000\nTZOFFSETTO:\+1100/);
    expect(tz).toMatch(/BEGIN:STANDARD\nTZOFFSETFROM:\+1100\nTZOFFSETTO:\+1000/);
  });

  // The first Sunday of October / April, per the RRULEs, must be where Intl says Sydney changes.
  const offsetHours = (d: Date) => {
    const name = new Intl.DateTimeFormat('en-AU', {
      timeZone: 'Australia/Sydney',
      timeZoneName: 'short',
    })
      .formatToParts(d)
      .find((p) => p.type === 'timeZoneName')?.value;
    return name;
  };
  const firstSunday = (year: number, month: number) => {
    const d = new Date(Date.UTC(year, month - 1, 1));
    d.setUTCDate(1 + ((7 - d.getUTCDay()) % 7));
    return d.getUTCDate();
  };
  it.each([2025, 2026, 2027, 2028])('matches Sydney daylight-saving changes in %i', (year) => {
    const oct = firstSunday(year, 10);
    // 02:00 AEST = 16:00 UTC the day before.
    const octUtc = Date.UTC(year, 9, oct - 1, 16, 0);
    expect(offsetHours(new Date(octUtc - 60_000))).toMatch(/AEST/);
    expect(offsetHours(new Date(octUtc))).toMatch(/AEDT/);
    const apr = firstSunday(year, 4);
    // 03:00 AEDT = 16:00 UTC the day before.
    const aprUtc = Date.UTC(year, 3, apr - 1, 16, 0);
    expect(offsetHours(new Date(aprUtc - 60_000))).toMatch(/AEDT/);
    expect(offsetHours(new Date(aprUtc))).toMatch(/AEST/);
  });
});

describe('helpers', () => {
  it('icsWindow is 14 days back to 8 weeks ahead', () => {
    expect(icsWindow('2026-11-28')).toEqual({ from: '2026-11-14', to: '2027-01-23' });
  });
  it('icsUtcStamp', () => {
    expect(icsUtcStamp(NOW)).toBe('20261128T010203Z');
  });
});

describe('strict parse (ical.js)', () => {
  it('parses into events with the expected fields, zone and escaped text', () => {
    const s = buildMealPlanIcs(
      base({
        entries: [
          {
            id: 'a',
            date: '2026-12-02',
            meal: 'dinner',
            kind: 'recipe',
            recipeId: 'r1',
            note: 'Mild, please; thanks',
          },
          { id: 'b', date: '2026-12-03', meal: null, kind: 'text', text: 'Eat out' },
        ],
        occurrences: [
          {
            ruleId: 'rule1',
            recurring: true,
            date: '2027-04-09',
            meal: 'lunch',
            kind: 'text',
            text: 'Soup',
          },
        ],
        recipeTitles: new Map([['r1', 'Lamb curry, mild; "Mum\'s" \\ best']]),
      }),
    );
    const root = new ICAL.Component(ICAL.parse(s));
    expect(root.getFirstPropertyValue('x-wr-calname')).toBe('Trolley meals');
    const zone = root.getFirstSubcomponent('vtimezone');
    expect(zone?.getFirstPropertyValue('tzid')).toBe('Australia/Sydney');
    ICAL.TimezoneService.register(zone as ICAL.Component);
    const evs = root.getAllSubcomponents('vevent').map((c) => new ICAL.Event(c));
    expect(evs).toHaveLength(3);
    const a = evs.find((e) => e.uid === 'a@trolley') as ICAL.Event;
    expect(a.summary).toBe('Lamb curry, mild; "Mum\'s" \\ best');
    expect(a.description).toBe(
      'Mild, please; thanks\n\nOpen recipe: https://trolley.example.com/recipes/r1',
    );
    // 18:00 in Sydney in December is AEDT (+11:00) = 07:00 UTC.
    expect(a.startDate.toJSDate().toISOString()).toBe('2026-12-02T07:00:00.000Z');
    expect(a.endDate.toJSDate().toISOString()).toBe('2026-12-02T08:00:00.000Z');
    const b = evs.find((e) => e.uid === 'b@trolley') as ICAL.Event;
    expect(b.startDate.isDate).toBe(true);
    expect(b.startDate.toString()).toBe('2026-12-03');
    // 12:00 in Sydney in April (after the first Sunday, the 4th) is AEST (+10:00) = 02:00 UTC.
    const c = evs.find((e) => e.uid === 'rule1-2027-04-09@trolley') as ICAL.Event;
    expect(c.startDate.toJSDate().toISOString()).toBe('2027-04-09T02:00:00.000Z');
    ICAL.TimezoneService.reset();
  });
});
