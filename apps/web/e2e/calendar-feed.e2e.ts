import { expect, test } from '@playwright/test';
import { expectNoHorizontalScroll, expectNoSeriousAxeViolations, signInToShell } from './helpers';

test.describe('Calendar feed', () => {
  test('create shows the link once, regenerate and turn off ask first', async ({ page }) => {
    await signInToShell(page);
    await page.goto('/settings');
    await page.getByRole('link', { name: /Calendar feed/ }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Calendar feed' })).toBeVisible();
    await expect(page.getByText('Keep the link private.')).toBeVisible();

    await page.getByRole('button', { name: 'Create calendar link' }).click();
    const panel = page.getByRole('region', { name: 'Your calendar link' });
    await expect(panel).toBeVisible();
    await expect(panel.getByTestId('feed-webcal')).toContainText(/^webcal:\/\/.*\/cal\/cal_/);
    await expect(panel.getByTestId('feed-https')).toContainText(/^https?:\/\/.*\/cal\/cal_/);
    await expect(panel.getByRole('link', { name: 'Add to iPhone Calendar' })).toHaveAttribute(
      'href',
      /^webcal:\/\//,
    );
    await expectNoHorizontalScroll(page);
    await expectNoSeriousAxeViolations(page);

    await panel.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByTestId('feed-https')).toHaveCount(0);
    await page.reload();
    await expect(page.getByText('Calendar feed is on')).toBeVisible();
    await expect(page.getByTestId('feed-https')).toHaveCount(0);

    await page.getByRole('button', { name: 'Regenerate link' }).click();
    await expect(page.getByRole('alertdialog', { name: 'Make a new link?' })).toBeVisible();
    await page.getByRole('button', { name: 'Regenerate', exact: true }).click();
    await expect(page.getByTestId('feed-https')).toBeVisible();

    await page.getByRole('button', { name: 'Turn off', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Turn off' }).click();
    await expect(page.getByRole('button', { name: 'Create calendar link' })).toBeVisible();
  });
});
