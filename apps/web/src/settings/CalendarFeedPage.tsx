import { useQueryClient } from '@tanstack/react-query';
import type { CalendarFeedStatus, CreateCalendarFeedResponse } from '@trolley/core';
import { CalendarDays, Loader2 } from 'lucide-react';
import { useState } from 'react';
import { createCalendarFeed, deleteCalendarFeed } from '../api';
import { Button } from '../components/Button';
import { ConfirmSheet } from '../components/ConfirmSheet';
import { PageHeader } from '../components/PageHeader';
import { ErrorView, Skeleton } from '../components/StateViews';
import { useToast } from '../components/Toast';
import { useOnlineStatus } from '../lib/useOnlineStatus';
import { useDelayedFlag } from '../search/hooks';
import { connectedDate, lastUsedLabel } from './connectedAppsFormat';
import { calendarFeedKey, useCalendarFeedQuery } from './hooks';

function LinkRow({
  label,
  value,
  testId,
  onCopy,
}: {
  label: string;
  value: string;
  testId: string;
  onCopy: (value: string) => void;
}) {
  return (
    <div className="mt-3 rounded-md bg-bg p-3">
      <p className="text-sm font-semibold">{label}</p>
      <p className="select-all break-all font-mono text-base" data-testid={testId}>
        {value}
      </p>
      <Button variant="secondary" className="mt-2" onClick={() => onCopy(value)}>
        Copy {label.toLowerCase()}
      </Button>
    </div>
  );
}

function Steps() {
  return (
    <section aria-labelledby="cal-steps" className="mt-8">
      <h2 id="cal-steps" className="text-lg font-semibold">
        Add it to your calendar
      </h2>
      <h3 className="mt-3 text-base font-semibold">iPhone</h3>
      <p className="mt-1 text-base text-muted">
        Tap <b>Add to iPhone Calendar</b> above. Or open <b>Settings</b>, <b>Calendar</b>,{' '}
        <b>Accounts</b>, <b>Add Account</b>, <b>Other</b>, <b>Add Subscribed Calendar</b>, and paste
        the <b>webcal</b> link.
      </p>
      <h3 className="mt-3 text-base font-semibold">Google Calendar</h3>
      <p className="mt-1 text-base text-muted">
        On a computer, open Google Calendar. Next to <b>Other calendars</b> choose <b>+</b>, then{' '}
        <b>From URL</b>, and paste the <b>https</b> link. Google can take several hours to show
        changes.
      </p>
    </section>
  );
}

/** Settings > Calendar feed: a private subscribable link to the meal plan (iCalendar). */
export function CalendarFeedPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const { online } = useOnlineStatus();
  const query = useCalendarFeedQuery();
  const showSkeleton = useDelayedFlag(query.isPending, 150);
  const [busy, setBusy] = useState(false);
  /** The links, held in memory only until the person leaves the page. */
  const [links, setLinks] = useState<CreateCalendarFeedResponse | null>(null);
  const [confirm, setConfirm] = useState<'regenerate' | 'off' | null>(null);

  const feed = query.data;

  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      toast.show('Copied');
    } catch {
      toast.show("Couldn't copy - select the link and copy it");
    }
  }

  async function create() {
    if (!online) {
      toast.show("You're offline. Reconnect to do this.");
      setConfirm(null);
      return;
    }
    setBusy(true);
    try {
      const res = await createCalendarFeed();
      setLinks(res);
      qc.setQueryData<CalendarFeedStatus>(calendarFeedKey, res.feed);
      if (confirm === 'regenerate') toast.show('New link made. The old one has stopped working.');
    } catch {
      toast.show("Couldn't make the link - try again");
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }

  async function turnOff() {
    if (!online) {
      toast.show("You're offline. Reconnect to do this.");
      setConfirm(null);
      return;
    }
    setBusy(true);
    try {
      await deleteCalendarFeed();
      setLinks(null);
      qc.setQueryData<CalendarFeedStatus>(calendarFeedKey, {
        exists: false,
        createdAt: null,
        lastFetchedAt: null,
      });
      toast.show('Calendar feed turned off');
    } catch {
      toast.show("Couldn't turn it off - try again");
    } finally {
      setBusy(false);
      setConfirm(null);
      void qc.invalidateQueries({ queryKey: calendarFeedKey });
    }
  }

  let body: React.ReactNode;
  if (query.isPending) {
    body = showSkeleton ? (
      <div aria-busy="true">
        <p className="sr-only">Loading</p>
        <Skeleton className="mt-6 h-[72px] rounded-md" />
      </div>
    ) : null;
  } else if (query.isError && !feed) {
    body = (
      <ErrorView
        title="Couldn't load the calendar feed"
        error={query.error}
        onRetry={() => void query.refetch()}
      />
    );
  } else if (!feed?.exists) {
    body = (
      <Button variant="primary" className="mt-6" disabled={busy} onClick={() => void create()}>
        {busy ? (
          <>
            <Loader2 aria-hidden className="h-5 w-5 animate-spin" />
            Creating...
          </>
        ) : (
          'Create calendar link'
        )}
      </Button>
    );
  } else {
    body = (
      <>
        {links ? (
          <section
            aria-label="Your calendar link"
            className="mt-6 rounded-md border-2 border-accent bg-surface p-4"
          >
            <p className="text-base font-semibold">Your calendar link</p>
            <p className="mt-1 text-base">
              Copy it now. For your safety it won&rsquo;t be shown again. If you lose it, make a new
              link.
            </p>
            <a
              href={links.webcalUrl}
              className="mt-3 flex min-h-12 items-center justify-center rounded-md bg-accent px-4 text-base font-semibold text-accent-on"
            >
              Add to iPhone Calendar
            </a>
            <LinkRow
              label="webcal link"
              value={links.webcalUrl}
              testId="feed-webcal"
              onCopy={(v) => void copy(v)}
            />
            <LinkRow
              label="https link"
              value={links.url}
              testId="feed-https"
              onCopy={(v) => void copy(v)}
            />
            <Button variant="secondary" className="mt-3" onClick={() => setLinks(null)}>
              Done
            </Button>
          </section>
        ) : (
          <div className="mt-6 rounded-md bg-surface p-4">
            <p className="text-base font-semibold">Calendar feed is on</p>
            <p className="mt-1 text-sm text-muted">
              Made {connectedDate(feed.createdAt ?? '')} -{' '}
              {feed.lastFetchedAt
                ? lastUsedLabel(feed.lastFetchedAt).replace('last used', 'last fetched')
                : 'not fetched yet'}
            </p>
            <p className="mt-2 text-base text-muted">
              The link can&rsquo;t be shown again. To add another device, make a new link.
            </p>
          </div>
        )}
        <div className="mt-3 flex flex-wrap gap-3">
          <Button variant="secondary" disabled={busy} onClick={() => setConfirm('regenerate')}>
            Regenerate link
          </Button>
          <button
            type="button"
            disabled={busy}
            onClick={() => setConfirm('off')}
            className="min-h-tap rounded-sm px-3 text-base font-semibold text-danger active:bg-danger-soft"
          >
            Turn off
          </button>
        </div>
      </>
    );
  }

  return (
    <div>
      <PageHeader title="Calendar feed" backTo="/settings" backLabel="Back to settings" />
      <main className="px-[max(16px,var(--safe-left))] pb-8 pt-4">
        <div className="flex items-start gap-3">
          <CalendarDays aria-hidden className="mt-1 h-6 w-6 shrink-0" />
          <p className="text-base text-muted">
            See your meal plan in your phone&rsquo;s calendar. Planned meals from two weeks ago to
            eight weeks ahead appear in a calendar called <b>Trolley meals</b>, including recurring
            meals. It updates by itself, though calendar apps can take a while to refresh.
          </p>
        </div>
        <p
          role="note"
          className="mt-4 rounded-md border border-border-subtle bg-surface p-3 text-base"
        >
          <b>Keep the link private.</b> Anyone who has it can see your meal plan. Don&rsquo;t share
          it. If it gets out, regenerate it.
        </p>
        {body}
        {feed?.exists && <Steps />}
      </main>
      {confirm === 'regenerate' && (
        <ConfirmSheet
          title="Make a new link?"
          description="The old link stops working. Calendars using it will go empty until you add the new one."
          busy={busy}
          confirm={busy ? 'Working...' : 'Regenerate'}
          cancel="Cancel"
          onConfirm={() => void create()}
          onCancel={() => setConfirm(null)}
        />
      )}
      {confirm === 'off' && (
        <ConfirmSheet
          title="Turn off the calendar feed?"
          description="The link stops working. You can make a new one any time."
          busy={busy}
          confirm={busy ? 'Turning off...' : 'Turn off'}
          cancel="Cancel"
          onConfirm={() => void turnOff()}
          onCancel={() => setConfirm(null)}
        />
      )}
    </div>
  );
}
