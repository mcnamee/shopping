import { useQuery } from '@tanstack/react-query';
import type { SpecialBuyView } from '@trolley/core';
import { ExternalLink } from 'lucide-react';
import { useState } from 'react';
import { getSpecialBuys } from '../api';

const partFmt = (opts: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('en-AU', { timeZone: 'UTC', ...opts });
const weekdayFmt = partFmt({ weekday: 'short' });
const dayFmt = partFmt({ day: 'numeric' });
const monthFmt = partFmt({ month: 'short' });

/** "On sale now" or "On sale Wed 17 Dec" (dates are Australia/Sydney calendar dates). */
export function onSaleLabel(c: Pick<SpecialBuyView, 'onSale' | 'onSaleDate'>): string {
  if (c.onSale) return 'On sale now';
  const d = new Date(`${c.onSaleDate}T00:00:00Z`);
  return `On sale ${weekdayFmt.format(d)} ${dayFmt.format(d)} ${monthFmt.format(d)}`;
}

function CampaignCard({ campaign }: { campaign: SpecialBuyView }) {
  const [imageOk, setImageOk] = useState(true);
  const when = onSaleLabel(campaign);
  return (
    <li className="relative w-64 shrink-0 snap-start">
      <a
        href={campaign.url}
        target="_blank"
        rel="noopener"
        className="flex h-full flex-col overflow-hidden rounded-md border border-border-subtle bg-surface-raised active:bg-surface"
      >
        <div className="aspect-[2/1] w-full bg-surface">
          {imageOk && (
            <img
              src={campaign.imageUrl}
              alt=""
              width={720}
              height={360}
              loading="lazy"
              decoding="async"
              onError={() => setImageOk(false)}
              className="h-full w-full object-cover"
            />
          )}
        </div>
        <div className="flex min-h-tap flex-col justify-center gap-0.5 px-3 py-2">
          <span className="text-base font-semibold text-text">{campaign.title}</span>
          <span
            className={`flex items-center gap-1 text-sm ${campaign.onSale ? 'font-semibold text-accent' : 'text-muted'}`}
          >
            {when}
            <ExternalLink aria-hidden className="h-3.5 w-3.5" />
            <span className="sr-only">(opens aldi.com.au in a new tab)</span>
          </span>
        </div>
      </a>
    </li>
  );
}

/**
 * ALDI's current and upcoming Special Buys campaigns on the Products tab's initial state
 * (D-134). Hidden while loading, on error and when there are none: it is a nicety, never a blocker.
 */
export function SpecialBuysSection() {
  const query = useQuery({
    queryKey: ['special-buys'],
    queryFn: getSpecialBuys,
    staleTime: 5 * 60_000,
    retry: false,
  });
  const campaigns = query.data?.campaigns ?? [];
  if (campaigns.length === 0) return null;
  return (
    <section aria-labelledby="special-buys-heading" className="pt-4">
      <h2 id="special-buys-heading" className="px-1 text-lg">
        Special Buys
      </h2>
      <div className="no-scrollbar -mx-4 mt-2 snap-x scroll-pl-4 overflow-x-auto overscroll-x-contain">
        <ul className="flex w-max gap-3 px-4 pb-1">
          {campaigns.map((c) => (
            <CampaignCard key={c.onSaleDate} campaign={c} />
          ))}
        </ul>
      </div>
    </section>
  );
}
