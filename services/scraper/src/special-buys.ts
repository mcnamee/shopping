/**
 * ALDI Special Buys campaigns (D-134). www.aldi.com.au/special-buys is server-rendered by
 * Nuxt: the campaign teasers (image, title, link) are in the HTML, one per on-sale date, so
 * one polite GET of the page is the whole data source (no api.aldi.com.au call involved).
 * Only the page's "cms-multilayout-teaser" blocks whose link is /special-buys/<YYYY-MM-DD>
 * count; the other teasers (catalogue, stock checker, returns policy) are ignored.
 * Writes touch SPECIALBUYS# keys only (IAM LeadingKeys, see infra).
 */
import { PutCommand } from '@aws-sdk/lib-dynamodb';
import {
  SPECIAL_BUYS_PK,
  isAldiImageUrl,
  isCampaignUrl,
  specialBuyTtl,
  type SpecialBuyCampaign,
} from '@trolley/core';
import { AldiBlockedError, AldiHttpError, DEFAULT_USER_AGENT } from './aldi-client';

export const SPECIAL_BUYS_PAGE = 'https://www.aldi.com.au/special-buys';
/** Width of the hotlinked image (ALDI serves 1440; cards are ~280 CSS px wide). */
const IMAGE_WIDTH = 720;

const ENTITIES: Record<string, string> = { amp: '&', quot: '"', lt: '<', gt: '>', apos: "'" };
function decode(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (m, name: string) => ENTITIES[name.toLowerCase()] ?? m);
}

function stripTags(s: string): string {
  return decode(s.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function resizeImage(src: string): string {
  try {
    const u = new URL(src);
    u.searchParams.set('wid', String(IMAGE_WIDTH));
    return u.toString();
  } catch {
    return src;
  }
}

/** Campaign teasers from the page HTML, de-duplicated by on-sale date, sorted by date. */
export function parseSpecialBuys(html: string): SpecialBuyCampaign[] {
  const byDate = new Map<string, SpecialBuyCampaign>();
  const blocks = html.split('class="cms-multilayout-teaser"').slice(1);
  for (const block of blocks) {
    // A block runs to the next teaser, so only look at its own link and title.
    const link = /<a\b[^>]*\bhref="([^"]+)"/.exec(block);
    const href = decode(link?.[1] ?? '');
    const abs = href.startsWith('/') ? `https://www.aldi.com.au${href}` : href;
    if (!isCampaignUrl(abs)) continue;
    const onSaleDate = abs.slice(-10);
    const img = /<img\b[^>]*\bsrc="([^"]+)"/.exec(block);
    const imageUrl = resizeImage(decode(img?.[1] ?? ''));
    const titleMatch = /cms-multilayout-teaser__title[^>]*>(.*?)<\/p>/s.exec(block);
    const title = stripTags(titleMatch?.[1] ?? '');
    if (!title || !isAldiImageUrl(imageUrl) || byDate.has(onSaleDate)) continue;
    byDate.set(onSaleDate, { onSaleDate, title, imageUrl, url: abs });
  }
  return [...byDate.values()].sort((a, b) => a.onSaleDate.localeCompare(b.onSaleDate));
}

export interface FetchSpecialBuysOptions {
  fetchImpl?: typeof fetch;
  userAgent?: string;
  timeoutMs?: number;
  /** Attempts for 429/5xx/network errors (default 3, 2 s then 4 s apart). */
  attempts?: number;
  sleep?: (ms: number) => Promise<void>;
  log?: (event: Record<string, unknown>) => void;
}

/** Fetches and parses the page. Throws on a block, an HTTP error, or when no campaign is found. */
export async function fetchSpecialBuys(
  options: FetchSpecialBuysOptions = {},
): Promise<SpecialBuyCampaign[]> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const sleep = options.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const attempts = options.attempts ?? 3;
  let last: unknown;
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) await sleep(2000 * 2 ** (attempt - 1));
    let res: Response;
    try {
      res = await fetchImpl(SPECIAL_BUYS_PAGE, {
        headers: { accept: 'text/html', 'user-agent': options.userAgent ?? DEFAULT_USER_AGENT },
        signal: AbortSignal.timeout(options.timeoutMs ?? 20_000),
      });
    } catch (err) {
      last = err;
      options.log?.({ level: 'warn', msg: 'special buys network error', attempt });
      continue;
    }
    const text = await res.text();
    if (res.status === 403) {
      throw new AldiBlockedError(403, SPECIAL_BUYS_PAGE, text.replace(/\s+/g, ' ').slice(0, 200));
    }
    if (!res.ok) {
      last = new AldiHttpError(res.status, SPECIAL_BUYS_PAGE, `status ${res.status}`);
      if (res.status === 429 || res.status >= 500) continue;
      throw last;
    }
    const campaigns = parseSpecialBuys(text);
    if (campaigns.length === 0) {
      throw new Error('No Special Buys campaigns found on the page (layout changed?)');
    }
    return campaigns;
  }
  throw last instanceof Error ? last : new Error(String(last));
}

/** The one DocumentClient method used (tests pass a fake). */
export interface PutSender {
  send(command: PutCommand): Promise<unknown>;
}

/** SPECIALBUYS#current / <onSaleDate>, TTL'd; PutItem only. */
export async function writeSpecialBuys(
  doc: PutSender,
  tableName: string,
  campaigns: readonly SpecialBuyCampaign[],
  fetchedAt: string,
): Promise<void> {
  for (const c of campaigns) {
    await doc.send(
      new PutCommand({
        TableName: tableName,
        Item: {
          pk: SPECIAL_BUYS_PK,
          sk: c.onSaleDate,
          entity: 'SpecialBuy',
          ...c,
          fetchedAt,
          ttl: specialBuyTtl(c.onSaleDate),
        },
      }),
    );
  }
}
