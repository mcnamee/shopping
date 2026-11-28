// @vitest-environment jsdom
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderMockApp } from '../test/mockApp';

vi.mock('../auth/service', async () => (await import('../test/authService')).serviceMock);

afterEach(async () => {
  cleanup();
  await new Promise((r) => setTimeout(r, 300));
});

describe('Calendar feed settings', () => {
  it('creates a link shown once with webcal and https variants, then regenerates and turns off', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const { user } = await renderMockApp('/settings/calendar-feed');
    vi.spyOn(navigator.clipboard, 'writeText').mockImplementation(writeText);
    expect(await screen.findByText(/Keep the link private/)).toBeVisible();
    await user.click(await screen.findByRole('button', { name: 'Create calendar link' }));

    const panel = await screen.findByRole('region', { name: 'Your calendar link' });
    const webcal = within(panel).getByTestId('feed-webcal').textContent ?? '';
    const https = within(panel).getByTestId('feed-https').textContent ?? '';
    expect(webcal).toMatch(/^webcal:\/\/.+\/cal\/cal_.+\.ics$/);
    expect(https).toMatch(/^https?:\/\/.+\/cal\/cal_.+\.ics$/);
    expect(webcal.replace(/^webcal:/, '')).toBe(https.replace(/^https?:/, ''));
    expect(within(panel).getByText(/won.t be shown again/)).toBeVisible();
    expect(within(panel).getByRole('link', { name: 'Add to iPhone Calendar' })).toHaveAttribute(
      'href',
      webcal,
    );
    expect(screen.getByText(/Add Subscribed Calendar/)).toBeVisible();
    expect(screen.getByText(/From URL/)).toBeVisible();

    await user.click(within(panel).getByRole('button', { name: 'Copy https link' }));
    expect(writeText).toHaveBeenCalledWith(https);
    await user.click(within(panel).getByRole('button', { name: 'Done' }));
    expect(screen.queryByTestId('feed-https')).toBeNull();
    expect(screen.getByText('Calendar feed is on')).toBeVisible();
    expect(screen.getByText(/not fetched yet/)).toBeVisible();

    // Regenerate: confirm first, then a different link.
    await user.click(screen.getByRole('button', { name: 'Regenerate link' }));
    const sheet = await screen.findByRole('alertdialog', { name: 'Make a new link?' });
    expect(within(sheet).getByText(/old link stops working/)).toBeVisible();
    await user.click(within(sheet).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Regenerate link' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Regenerate' }),
    );
    const next = (await screen.findByTestId('feed-https')).textContent;
    expect(next).not.toBe(https);

    // Turn off.
    await user.click(screen.getByRole('button', { name: 'Turn off' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Turn off' }),
    );
    expect(await screen.findByRole('button', { name: 'Create calendar link' })).toBeVisible();
    await waitFor(() => expect(screen.queryByTestId('feed-https')).toBeNull());
  });

  it('is reachable from Settings', async () => {
    const { user } = await renderMockApp('/settings');
    await user.click(await screen.findByRole('link', { name: /Calendar feed/ }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Calendar feed' })).toBeVisible();
  });
});
