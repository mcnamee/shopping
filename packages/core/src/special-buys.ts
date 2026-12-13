/**
 * ALDI Special Buys campaigns (D-134): one per on-sale date, as ALDI's /special-buys page
 * presents them (same image and title). Scraped on a GitHub runner, stored as
 * `SPECIALBUYS#current` / `<onSaleDate>` items, served by GET /api/special-buys.
 */
import { addDays } from './meal-plan';

export interface SpecialBuyCampaign {
  /** ISO date (YYYY-MM-DD) the campaign goes on sale in store (Australia/Sydney). */
  onSaleDate: string;
  /** ALDI's own teaser title, e.g. "Wednesday 16th December". */
  title: string;
  /** ALDI CDN image (hotlinked, D-033), https on an `aldi.cx` host. */
  imageUrl: string;
  /** Campaign page, https://www.aldi.com.au/special-buys/<date>. */
  url: string;
}

/** API view: the campaign plus whether it is on sale now (computed server-side). */
export interface SpecialBuyView extends SpecialBuyCampaign {
  onSale: boolean;
}

/** GET /api/special-buys: on sale now first (newest first), then upcoming by date. */
export interface SpecialBuysResponse {
  campaigns: SpecialBuyView[];
}

/** Partition holding every current campaign (sk = onSaleDate). */
export const SPECIAL_BUYS_PK = 'SPECIALBUYS#current';
/** Campaigns stay visible this many days after their on-sale date. */
export const SPECIAL_BUYS_VISIBLE_DAYS = 7;
/** DynamoDB TTL: a week after the visibility window, so clock skew never drops a live item. */
export const SPECIAL_BUYS_TTL_DAYS = 14;

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function isCampaignUrl(url: string): boolean {
  return /^https:\/\/www\.aldi\.com\.au\/special-buys\/\d{4}-\d{2}-\d{2}$/.test(url);
}

export function isAldiImageUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && (u.hostname === 'aldi.cx' || u.hostname.endsWith('.aldi.cx'));
  } catch {
    return false;
  }
}

export function isSpecialBuyCampaign(v: unknown): v is SpecialBuyCampaign {
  if (typeof v !== 'object' || v === null) return false;
  const c = v as Record<string, unknown>;
  return (
    typeof c.onSaleDate === 'string' &&
    DATE.test(c.onSaleDate) &&
    typeof c.title === 'string' &&
    c.title.trim() !== '' &&
    typeof c.imageUrl === 'string' &&
    isAldiImageUrl(c.imageUrl) &&
    typeof c.url === 'string' &&
    isCampaignUrl(c.url)
  );
}

/** Epoch seconds for the item TTL attribute. */
export function specialBuyTtl(onSaleDate: string): number {
  return Math.floor(Date.parse(`${addDays(onSaleDate, SPECIAL_BUYS_TTL_DAYS)}T00:00:00Z`) / 1000);
}

/**
 * Valid campaigns only, minus ones more than 7 days past their on-sale date, ordered:
 * on sale now first (most recent first), then upcoming by date (soonest first).
 * `today` is the Australia/Sydney date (YYYY-MM-DD).
 */
export function selectSpecialBuys(items: readonly unknown[], today: string): SpecialBuyView[] {
  const oldest = addDays(today, -SPECIAL_BUYS_VISIBLE_DAYS);
  const seen = new Set<string>();
  const views: SpecialBuyView[] = [];
  for (const raw of items) {
    if (!isSpecialBuyCampaign(raw) || raw.onSaleDate < oldest || seen.has(raw.onSaleDate)) continue;
    seen.add(raw.onSaleDate);
    const { onSaleDate, title, imageUrl, url } = raw;
    views.push({ onSaleDate, title, imageUrl, url, onSale: onSaleDate <= today });
  }
  return views.sort((a, b) =>
    a.onSale !== b.onSale
      ? a.onSale
        ? -1
        : 1
      : a.onSale
        ? b.onSaleDate.localeCompare(a.onSaleDate)
        : a.onSaleDate.localeCompare(b.onSaleDate),
  );
}
