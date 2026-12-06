// @vitest-environment jsdom
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import type { Recipe, RecipesResponse } from '@trolley/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { callMock, renderMockApp } from '../test/mockApp';
import { resetTickQueue } from '../offline/tickQueue';
import { normaliseWebAddress } from './ImportUrlSheet';

vi.mock('../auth/service', async () => (await import('../test/authService')).serviceMock);
vi.mock('./image', () => ({
  prepareRecipePhoto: vi.fn(async () => ({
    full: new Blob(['full'], { type: 'image/jpeg' }),
    thumb: new Blob(['thumb'], { type: 'image/jpeg' }),
  })),
}));
const upload = vi.hoisted(() => ({ calls: 0 }));
vi.mock('../api/recipePhotos', () => ({
  uploadRecipePhoto: vi.fn(async () => {
    upload.calls += 1;
  }),
}));

beforeEach(() => {
  upload.calls = 0;
  vi.stubGlobal(
    'URL',
    Object.assign(URL, { createObjectURL: () => 'blob:preview', revokeObjectURL: () => {} }),
  );
});
afterEach(async () => {
  vi.unstubAllGlobals();
  resetTickQueue();
  cleanup();
  await new Promise((resolve) => setTimeout(resolve, 200));
});

const SITE = 'https://www.example.com/chicken-chasseur/';

/** user-event installs its own navigator.clipboard in setup(), so tests override it after. */
function setClipboard(clipboard: unknown) {
  Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true });
}

async function openWebsiteSheet(clipboard?: { value: unknown }) {
  const app = await renderMockApp('/recipes');
  await screen.findByRole('link', { name: /Lamb curry/ }, { timeout: 3000 });
  if (clipboard) setClipboard(clipboard.value);
  await app.user.click(screen.getByRole('button', { name: 'Add recipe' }));
  const menu = await screen.findByRole('dialog', { name: 'Add a recipe' });
  await app.user.click(within(menu).getByRole('button', { name: /From a website/ }));
  const sheet = await screen.findByRole('dialog', { name: 'Add from a website' });
  return { ...app, sheet };
}

async function importFrom(url: string) {
  const app = await openWebsiteSheet();
  await app.user.type(within(app.sheet).getByLabelText('Recipe web address'), url);
  await app.user.click(within(app.sheet).getByRole('button', { name: 'Import' }));
  return app;
}

describe('normaliseWebAddress', () => {
  it('accepts http(s) addresses and adds https:// when missing', () => {
    expect(normaliseWebAddress('https://example.com/r')).toBe('https://example.com/r');
    expect(normaliseWebAddress('  http://example.com/r?x=1 ')).toBe('http://example.com/r?x=1');
    expect(normaliseWebAddress('www.example.com/r')).toBe('https://www.example.com/r');
  });
  it.each([
    '',
    '   ',
    'hello',
    'ftp://example.com/',
    'javascript:alert(1)',
    'two words.com',
    'localhost',
  ])('rejects %j', (v) => {
    expect(normaliseWebAddress(v)).toBeNull();
  });
});

describe('+ menu', () => {
  it('offers New recipe and From a website; no Mela button on the Meals screen', async () => {
    const { user } = await renderMockApp('/recipes');
    await screen.findByRole('link', { name: /Lamb curry/ }, { timeout: 3000 });
    expect(screen.queryByRole('button', { name: /Mela/ })).toBeNull();
    expect(screen.queryByTestId('mela-file-input')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Add recipe' }));
    const menu = await screen.findByRole('dialog', { name: 'Add a recipe' });
    expect(within(menu).getByRole('button', { name: /New recipe/ })).toBeVisible();
    await user.click(within(menu).getByRole('button', { name: /New recipe/ }));
    expect(await screen.findByRole('heading', { name: 'Add recipe' })).toBeVisible();
  });
});

describe('From a website', () => {
  it('opens the editor prefilled with a photo, then saves with a normal create', async () => {
    const { user } = await importFrom(SITE);
    expect(
      await screen.findByRole('heading', { name: 'Add recipe' }, { timeout: 4000 }),
    ).toBeVisible();
    expect(screen.getByLabelText('Title')).toHaveValue("JB's Chicken Chasseur");
    expect(screen.getByLabelText('Serves')).toHaveValue('Serves 4');
    expect(screen.getByLabelText('Total time')).toHaveValue('1 hr');
    expect((screen.getByLabelText('Ingredients') as HTMLTextAreaElement).value).toContain(
      '# Sauce Chasseur\n400g white mushrooms',
    );
    expect(screen.getByLabelText('Source link')).toHaveValue(SITE);
    expect(screen.getByText(/Imported from example.com/)).toBeVisible();
    await waitFor(() =>
      expect(screen.getByRole('img', { name: 'Recipe photo preview' })).toHaveAttribute(
        'src',
        'blob:preview',
      ),
    );
    // Nothing is saved yet.
    const before = await callMock<RecipesResponse>('GET', '/recipes');
    expect(before.body.recipes.find((r) => r.title.includes('Chasseur'))).toBeUndefined();

    await user.clear(screen.getByLabelText('Title'));
    await user.type(screen.getByLabelText('Title'), 'Chicken chasseur');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Chicken chasseur' }, { timeout: 4000 }),
    ).toBeVisible();
    expect(upload.calls).toBe(1);
    const after = await callMock<RecipesResponse>('GET', '/recipes');
    const saved = after.body.recipes.find((r) => r.title === 'Chicken chasseur');
    expect(saved?.sourceUrl).toBe(SITE);
    const full = await callMock<Recipe>('GET', `/recipes/${saved?.id ?? ''}`);
    expect(full.body.photoKey).toBeTruthy();
    expect(full.body.ingredients).toContain('# For serving');
  });

  it('Cancel (back) discards the draft after a confirmation', async () => {
    const { user } = await importFrom(SITE);
    await screen.findByLabelText('Title', {}, { timeout: 4000 });
    await user.click(screen.getByRole('link', { name: 'Back' }));
    await user.click(await screen.findByRole('button', { name: 'Discard' }));
    await screen.findByRole('link', { name: /Lamb curry/ }, { timeout: 3000 });
    const res = await callMock<RecipesResponse>('GET', '/recipes');
    expect(res.body.recipes.some((r) => r.title.includes('Chasseur'))).toBe(false);
  });

  it('works without a photo', async () => {
    await importFrom(`${SITE}?nophoto`);
    await screen.findByLabelText('Title', {}, { timeout: 4000 });
    expect(screen.getByRole('button', { name: 'Add photo' })).toBeVisible();
  });

  it('validates the address inline without calling the server', async () => {
    const { user, sheet } = await openWebsiteSheet();
    const input = within(sheet).getByLabelText('Recipe web address');
    expect(within(sheet).getByRole('button', { name: 'Import' })).toBeDisabled();
    await user.type(input, 'not a link');
    await user.click(within(sheet).getByRole('button', { name: 'Import' }));
    expect(within(sheet).getByText(/Enter the web address of a recipe/)).toBeVisible();
    expect(input).toHaveAttribute('aria-invalid', 'true');
  });

  it.each([
    ['blocked', 'That website blocked us from reading the page.'],
    ['norecipe', "We couldn't find a recipe on that page"],
    ['slow', 'That website took too long to answer. Try again in a moment.'],
  ])('shows the %s error inline and lets the person try again', async (word, message) => {
    const { user, sheet } = await importFrom(`https://example.com/${word}`);
    expect(await within(sheet).findByText(message, {}, { timeout: 4000 })).toBeVisible();
    expect(within(sheet).getByLabelText('Recipe web address')).toHaveValue(
      `https://example.com/${word}`,
    );
    await user.click(within(sheet).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows a network error message', async () => {
    const app = await openWebsiteSheet();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    await app.user.type(within(app.sheet).getByLabelText('Recipe web address'), SITE);
    await app.user.click(within(app.sheet).getByRole('button', { name: 'Import' }));
    expect(await within(app.sheet).findByText(/Couldn't reach Trolley/)).toBeVisible();
  });

  it('offers Open existing or Import anyway for an address already saved', async () => {
    const { user } = await importFrom(SITE);
    await screen.findByLabelText('Title', {}, { timeout: 4000 });
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByRole(
      'heading',
      { level: 1, name: "JB's Chicken Chasseur" },
      { timeout: 4000 },
    );
    await user.click(screen.getByRole('link', { name: 'Back to Recipes' }));
    await screen.findByRole('link', { name: /Lamb curry/ }, { timeout: 3000 });

    const again = async () => {
      await user.click(screen.getByRole('button', { name: 'Add recipe' }));
      const menu = await screen.findByRole('dialog', { name: 'Add a recipe' });
      await user.click(within(menu).getByRole('button', { name: /From a website/ }));
      const sheet = await screen.findByRole('dialog', { name: 'Add from a website' });
      // A different spelling of the same address (www, tracking, no trailing slash).
      await user.type(
        within(sheet).getByLabelText('Recipe web address'),
        'https://example.com/chicken-chasseur?utm_source=news',
      );
      await user.click(within(sheet).getByRole('button', { name: 'Import' }));
      return screen.findByRole('dialog', { name: 'Already in Trolley' }, { timeout: 4000 });
    };

    let dup = await again();
    expect(within(dup).getByText("JB's Chicken Chasseur")).toBeVisible();
    await user.click(within(dup).getByRole('button', { name: 'Open existing' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: "JB's Chicken Chasseur" }),
    ).toBeVisible();

    await user.click(screen.getByRole('link', { name: 'Back to Recipes' }));
    await screen.findByRole('link', { name: /Lamb curry/ }, { timeout: 3000 });
    dup = await again();
    await user.click(within(dup).getByRole('button', { name: 'Import anyway' }));
    expect(
      await screen.findByRole('heading', { name: 'Add recipe' }, { timeout: 4000 }),
    ).toBeVisible();
    expect(screen.getByLabelText('Title')).toHaveValue("JB's Chicken Chasseur");
  });

  it('shows Paste only when the clipboard can be read, and uses it', async () => {
    const readText = vi.fn().mockResolvedValue('  https://example.com/pasted  ');
    const { user, sheet } = await openWebsiteSheet({ value: { readText } });
    await user.click(within(sheet).getByRole('button', { name: 'Paste' }));
    await waitFor(() =>
      expect(within(sheet).getByLabelText('Recipe web address')).toHaveValue(
        'https://example.com/pasted',
      ),
    );
  });

  it('keeps the box usable when the clipboard is refused', async () => {
    const readText = vi.fn().mockRejectedValue(new Error('denied'));
    const { user, sheet } = await openWebsiteSheet({ value: { readText } });
    await user.click(within(sheet).getByRole('button', { name: 'Paste' }));
    expect(within(sheet).getByLabelText('Recipe web address')).toHaveValue('');
    expect(within(sheet).queryByRole('alert')).toBeNull();
  });

  it('hides Paste when the clipboard API is missing', async () => {
    const { sheet } = await openWebsiteSheet({ value: undefined });
    expect(within(sheet).queryByRole('button', { name: 'Paste' })).toBeNull();
  });
});

describe('Settings', () => {
  it('has Import recipes from Mela, opening the file picker', async () => {
    const { user } = await renderMockApp('/settings');
    const row = await screen.findByRole(
      'button',
      { name: /Import recipes from Mela/ },
      { timeout: 3000 },
    );
    const input = screen.getByTestId('mela-file-input') as HTMLInputElement;
    const click = vi.spyOn(input, 'click');
    await user.click(row);
    expect(click).toHaveBeenCalled();
  });
});
