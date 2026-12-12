import { estimateListTotal, type EstimateItem, type ListTotalEstimate } from '@trolley/core';
import { useId, useRef } from 'react';
import { BottomSheet } from '../components/BottomSheet';
import { Button } from '../components/Button';
import { formatPrice } from '../search/format';
import { SheetHeader } from './ListSheets';

/** Estimate for the items as shown; null for an empty list (nothing to estimate). */
export function useListEstimate(items: readonly EstimateItem[]): ListTotalEstimate | null {
  return items.length === 0 ? null : estimateListTotal(items);
}

/** "Est. $84.20 · 3 not priced": a 44px tap target that opens the info sheet. */
export function EstimateButton({
  estimate,
  readOnly,
  onOpen,
}: {
  estimate: ListTotalEstimate;
  readOnly: boolean;
  onOpen: (button: HTMLButtonElement) => void;
}) {
  const notPriced = estimate.unpriced.length;
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      onClick={(e) => onOpen(e.currentTarget)}
      className="-my-2 -ml-1 flex min-h-11 items-center gap-1 rounded-sm px-1 text-left text-sm font-normal tabular-nums text-muted underline decoration-dotted underline-offset-4"
    >
      <span>
        {readOnly ? 'Est. total' : 'Est.'} {formatPrice(estimate.totalCents)}
      </span>
      {notPriced > 0 && <span>· {notPriced} not priced</span>}
    </button>
  );
}

export function EstimateSheet({
  estimate,
  onClose,
  returnFocusRef,
}: {
  estimate: ListTotalEstimate;
  onClose: () => void;
  returnFocusRef?: React.RefObject<HTMLElement | null>;
}) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  return (
    <BottomSheet
      labelledBy={headingId}
      initialFocusRef={heading}
      {...(returnFocusRef ? { returnFocusRef } : {})}
      onClose={onClose}
      header={
        <SheetHeader
          id={headingId}
          title={`Estimated total ${formatPrice(estimate.totalCents)}`}
          headingRef={heading}
          onClose={onClose}
        />
      }
      footer={<Button onClick={onClose}>Done</Button>}
    >
      <p className="text-base text-muted">
        This is an estimate from ALDI&apos;s website prices for your store. Loose items and weights
        are approximate, and packs are rounded up. Your receipt will differ a little.
      </p>
      {estimate.unpriced.length > 0 ? (
        <div className="mt-4">
          <h3 className="text-base font-semibold">Not priced ({estimate.unpriced.length})</h3>
          <p className="text-sm text-muted">These aren&apos;t in the total.</p>
          <ul className="mt-2 divide-y divide-border-subtle">
            {estimate.unpriced.map((i, n) => (
              <li key={`${i.product.productId}-${n}`} className="py-2 text-base">
                {i.product.name}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="mt-4 text-base">Every item has a price.</p>
      )}
    </BottomSheet>
  );
}
