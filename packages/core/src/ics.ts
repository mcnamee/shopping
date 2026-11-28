/**
 * iCalendar (RFC 5545) builder for the meal-plan calendar feed (D-129). Pure: no I/O, no
 * clock; the caller passes `now`. Timed meals use TZID=Australia/Sydney with a VTIMEZONE
 * block carrying the AEDT/AEST rules, so calendar apps do the daylight-saving maths.
 */
import { addDays } from './meal-plan';
import type { MealPlanEntry, PlanMeal } from './meal-plan';
import type { PlanOccurrence } from './meal-plan-recurring';

export const ICS_TZID = 'Australia/Sydney';
export const ICS_CALNAME = 'Trolley meals';
/** Feed window: 14 days back, 8 weeks ahead of today. */
export const ICS_DAYS_BACK = 14;
export const ICS_DAYS_AHEAD = 56;

/** Local start and end hour per meal; entries with no meal are all-day. */
export const ICS_MEAL_HOURS: Record<PlanMeal, readonly [number, number]> = {
  breakfast: [7, 8],
  lunch: [12, 13],
  dinner: [18, 19],
};

/**
 * Daylight time starts the first Sunday of October at 02:00 standard time (+10:00 to +11:00)
 * and ends the first Sunday of April at 03:00 daylight time (+11:00 to +10:00).
 */
export const VTIMEZONE_LINES: readonly string[] = [
  'BEGIN:VTIMEZONE',
  `TZID:${ICS_TZID}`,
  `X-LIC-LOCATION:${ICS_TZID}`,
  'BEGIN:DAYLIGHT',
  'TZOFFSETFROM:+1000',
  'TZOFFSETTO:+1100',
  'TZNAME:AEDT',
  'DTSTART:19701004T020000',
  'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=1SU',
  'END:DAYLIGHT',
  'BEGIN:STANDARD',
  'TZOFFSETFROM:+1100',
  'TZOFFSETTO:+1000',
  'TZNAME:AEST',
  'DTSTART:19700405T030000',
  'RRULE:FREQ=YEARLY;BYMONTH=4;BYDAY=1SU',
  'END:STANDARD',
  'END:VTIMEZONE',
];

/** Escape a TEXT value: backslash, semicolon, comma and newlines (RFC 5545 3.3.11). */
export function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, String.raw`\;`)
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

/** Fold a content line at 75 octets (never inside a UTF-8 character); continuations start with a space. */
export function foldIcsLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let bytes = 0;
  let limit = 75;
  for (const ch of line) {
    const n = Buffer.byteLength(ch, 'utf8');
    if (bytes + n > limit) {
      out.push(cur);
      cur = ' ';
      bytes = 1;
      limit = 75;
    }
    cur += ch;
    bytes += n;
  }
  out.push(cur);
  return out;
}

const compact = (date: string) => date.replace(/-/g, '');
const pad2 = (n: number) => String(n).padStart(2, '0');

/** `YYYYMMDDTHHMMSSZ` in UTC. */
export function icsUtcStamp(d: Date): string {
  const iso = d.toISOString(); // 2026-11-28T01:02:03.456Z
  return `${compact(iso.slice(0, 10))}T${iso.slice(11, 19).replace(/:/g, '')}Z`;
}

export interface IcsInput {
  /** `https://host`, no trailing slash. */
  origin: string;
  now: Date;
  entries: readonly Pick<
    MealPlanEntry,
    'id' | 'date' | 'meal' | 'kind' | 'recipeId' | 'text' | 'note'
  >[];
  occurrences: readonly PlanOccurrence[];
  /** Recipe titles by id; a recipe missing from the map was deleted. */
  recipeTitles: ReadonlyMap<string, string>;
}

interface Item {
  uid: string;
  date: string;
  meal: PlanMeal | null;
  kind: 'recipe' | 'text';
  recipeId?: string | undefined;
  text?: string | undefined;
  note?: string | undefined;
}

export const RECIPE_DELETED_TITLE = 'Recipe deleted';

function eventLines(item: Item, input: IcsInput): string[] {
  const stamp = icsUtcStamp(input.now);
  const lines = ['BEGIN:VEVENT', `UID:${item.uid}`, `DTSTAMP:${stamp}`];
  if (item.meal) {
    const [from, to] = ICS_MEAL_HOURS[item.meal];
    lines.push(
      `DTSTART;TZID=${ICS_TZID}:${compact(item.date)}T${pad2(from)}0000`,
      `DTEND;TZID=${ICS_TZID}:${compact(item.date)}T${pad2(to)}0000`,
    );
  } else {
    lines.push(
      `DTSTART;VALUE=DATE:${compact(item.date)}`,
      `DTEND;VALUE=DATE:${compact(addDays(item.date, 1))}`,
    );
  }
  const isRecipe = item.kind === 'recipe' && item.recipeId;
  const title = isRecipe
    ? (input.recipeTitles.get(item.recipeId as string) ?? RECIPE_DELETED_TITLE)
    : (item.text ?? '');
  lines.push(`SUMMARY:${escapeIcsText(title)}`);
  const url = isRecipe ? `${input.origin}/recipes/${item.recipeId as string}` : null;
  const parts = [item.note, url ? `Open recipe: ${url}` : null].filter((p): p is string => !!p);
  if (parts.length) lines.push(`DESCRIPTION:${escapeIcsText(parts.join('\n\n'))}`);
  if (url) lines.push(`URL:${url}`);
  lines.push('TRANSP:TRANSPARENT', 'END:VEVENT');
  return lines;
}

/** The whole VCALENDAR, CRLF line endings, folded, with a trailing CRLF. */
export function buildMealPlanIcs(input: IcsInput): string {
  const items: Item[] = [
    ...input.entries.map((e) => ({ ...e, uid: `${e.id}@trolley` })),
    ...input.occurrences.map((o) => ({ ...o, uid: `${o.ruleId}-${o.date}@trolley` })),
  ].sort((a, b) => a.date.localeCompare(b.date) || a.uid.localeCompare(b.uid));
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Trolley//Meal plan//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${ICS_CALNAME}`,
    `X-WR-TIMEZONE:${ICS_TZID}`,
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
    'X-PUBLISHED-TTL:PT1H',
    ...VTIMEZONE_LINES,
    ...items.flatMap((i) => eventLines(i, input)),
    'END:VCALENDAR',
  ];
  return lines.flatMap(foldIcsLine).join('\r\n') + '\r\n';
}

/** Inclusive date window of the feed around `today` (YYYY-MM-DD). */
export function icsWindow(today: string): { from: string; to: string } {
  return { from: addDays(today, -ICS_DAYS_BACK), to: addDays(today, ICS_DAYS_AHEAD) };
}
