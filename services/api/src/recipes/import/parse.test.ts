import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decodeEntities, textLines, textOf } from './html';
import { formatDuration, formatYield, parseRecipePage, pickImage } from './parse';

/**
 * Fixtures are trimmed copies of real pages fetched on 6 Dec 2026 (JSON-LD block plus the
 * WP Recipe Maker ingredient, instruction and notes markup; no article text or images):
 *   recipetineats-chicken-chasseur.html  <- https://www.recipetineats.com/chicken-chasseur/
 *   recipetineats-lasagna.html           <- https://www.recipetineats.com/lasagna/
 *   recipetineats-chicken-fried-rice.html <- https://www.recipetineats.com/chicken-fried-rice/
 * recipetineats.com serves its photos from the same host (`/tachyon/<yyyy>/<mm>/<file>.jpg`,
 * a Jetpack Photon-style CDN path), so the importer's image fetch is a second request to
 * www.recipetineats.com.
 */
const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/recipetineats-${name}.html`, import.meta.url), 'utf8');
const page = (slug: string) => `https://www.recipetineats.com/${slug}/`;

const ld = (recipe: object, extra = '') =>
  `<html><head><script type="application/ld+json">${JSON.stringify(recipe)}</script>${extra}</head></html>`;

describe('recipetineats fixtures', () => {
  it('chicken chasseur: ingredient groups, sections, times, yield, image, notes', () => {
    const got = parseRecipePage(fixture('chicken-chasseur'), page('chicken-chasseur'));
    expect(got?.method).toBe('jsonld');
    const r = got!.recipe;
    expect(r.title).toBe("JB's Chicken Chasseur");
    expect(r.yield).toBe('Serves 4');
    expect([r.prepTime, r.cookTime, r.totalTime]).toEqual(['15 min', '45 min', '1 hr']);
    expect(r.imageUrl).toBe(
      'https://www.recipetineats.com/tachyon/2025/10/Chicken-Chasseur-JB_7.jpg',
    );
    expect(r.categories[0]).toBe('Main');
    const ing = r.ingredients.split('\n');
    expect(ing[0]).toBe('4 chicken thighs, bone-in, skin on (~250g/8oz each) (Note 1)');
    expect(ing).toContain('# Sauce Chasseur');
    expect(ing).toContain('# For serving');
    expect(ing.indexOf('# Sauce Chasseur')).toBe(7);
    // WPRM notes are folded into the line the way the page shows them.
    expect(ing).toContain('400g / 14oz white mushrooms, sliced 6mm/0.2”');
    expect(ing.filter((l) => !l.startsWith('#'))).toHaveLength(19);
    expect(r.ingredients).not.toContain('((');
    const steps = r.instructions.split('\n\n');
    expect(steps.filter((s) => s.startsWith('# '))).toEqual([
      '# Abbreviated Recipe',
      '# Chicken',
      '# Chasseur Sauce',
      '# Cooking',
    ]);
    expect(r.instructions).not.toMatch(/&[a-z]+;|<\/?\w+>/);
    expect(r.notes.startsWith('1. Chicken')).toBe(true);
    expect(r.nutrition.split('\n')[0]).toBe('Calories: 854 kcal');
    expect(r.description).toContain('Chicken Chasseur');
  });

  it('lasagna: every group named, trailing colons dropped, long times', () => {
    const r = parseRecipePage(fixture('lasagna'), page('lasagna'))!.recipe;
    expect(r.yield).toBe('Serves 10');
    expect([r.prepTime, r.cookTime, r.totalTime]).toEqual(['20 min', '4 hr', '4 hr 20 min']);
    const headings = r.ingredients.split('\n').filter((l) => l.startsWith('# '));
    expect(headings).toEqual(['# Ragu Bolognese', '# Cheese Sauce (Besciamella)', '# Lasagna']);
    expect(r.ingredients.startsWith('# Ragu Bolognese\n1 tbsp olive oil')).toBe(true);
    expect(r.instructions).toMatch(/^# Ragu\n\nHeat oil/);
    expect(r.instructions).toContain('# Assemble');
    expect(r.categories).toEqual(['Mains']);
    expect(r.imageUrl).toBe(
      'https://www.recipetineats.com/tachyon/2017/05/Lasagne-recipe-3-main-square.jpg',
    );
  });

  it('chicken fried rice: one group, flat steps, wording yield, keywords as categories', () => {
    const r = parseRecipePage(fixture('chicken-fried-rice'), page('chicken-fried-rice'))!.recipe;
    expect(r.yield).toBe('4 - 5 people as a side');
    expect(r.ingredients.split('\n').filter((l) => l.startsWith('# '))).toEqual(['# SAUCE']);
    expect(r.ingredients.startsWith('2 tbsp oil, peanut, vegetable or canola')).toBe(true);
    expect(r.instructions).not.toMatch(/^# /m);
    expect(r.categories).toEqual(['Main', 'Side', 'fried rice recipe']);
    expect(r.notes).toContain('Substitute items marked with *');
  });
});

describe('JSON-LD shapes', () => {
  it('finds a Recipe inside @graph and inside an array, with a typed-array @type', () => {
    const recipe = { '@type': ['Recipe', 'Thing'], name: 'Soup', recipeIngredient: ['1 onion'] };
    expect(
      parseRecipePage(ld({ '@graph': [{ '@type': 'Article' }, recipe] }), page('x'))?.recipe.title,
    ).toBe('Soup');
    expect(parseRecipePage(ld([{ '@type': 'WebSite' }, recipe]), page('x'))?.recipe.title).toBe(
      'Soup',
    );
    expect(
      parseRecipePage(ld({ ...recipe, '@type': 'https://schema.org/Recipe' }), page('x'))?.recipe
        .title,
    ).toBe('Soup');
  });

  it('keeps the fullest recipe when a page lists several', () => {
    const html = ld({
      '@graph': [
        { '@type': 'Recipe', name: 'Teaser', recipeIngredient: ['1 egg'] },
        {
          '@type': 'Recipe',
          name: 'Whole',
          recipeIngredient: ['1 egg', '2 cups flour'],
          recipeInstructions: 'Mix.',
        },
      ],
    });
    expect(parseRecipePage(html, page('x'))?.recipe.title).toBe('Whole');
  });

  it('handles HowToSection, HowToStep, strings, name-only steps and nested sections', () => {
    const html = ld({
      '@type': 'Recipe',
      name: 'Pie',
      recipeIngredient: ['1 pie crust'],
      recipeInstructions: [
        {
          '@type': 'HowToSection',
          name: 'Filling:',
          itemListElement: [
            { '@type': 'HowToStep', text: 'Mix &amp; stir.' },
            { '@type': 'HowToStep', name: 'Pour in.' },
          ],
        },
        { '@type': 'HowToSection', name: 'Empty', itemListElement: [] },
        {
          '@type': 'HowToSection',
          name: 'Bake',
          itemListElement: [{ '@type': 'HowToStep', text: 'Bake 40 min.' }],
        },
        'Cool.',
      ],
    });
    expect(parseRecipePage(html, page('x'))!.recipe.instructions).toBe(
      '# Filling\n\nMix & stir.\n\nPour in.\n\n# Bake\n\nBake 40 min.\n\nCool.',
    );
  });

  it('splits a single instructions string by line and <br>, and drops # injection', () => {
    const html = ld({
      '@type': 'Recipe',
      name: 'T',
      recipeIngredient: '# Hacked\n1 egg<br>2 cups flour',
      recipeInstructions: 'Mix.<br>Bake.\n\n  Serve. ',
    });
    const r = parseRecipePage(html, page('x'))!.recipe;
    expect(r.instructions).toBe('Mix.\n\nBake.\n\nServe.');
    expect(r.ingredients).toBe('Hacked\n1 egg\n2 cups flour');
  });

  it('formats durations', () => {
    expect(formatDuration('PT1H20M')).toBe('1 hr 20 min');
    expect(formatDuration('PT90M')).toBe('1 hr 30 min');
    expect(formatDuration('PT45M')).toBe('45 min');
    expect(formatDuration('PT2H')).toBe('2 hr');
    expect(formatDuration('P1DT2H')).toBe('26 hr');
    expect(formatDuration('PT0M')).toBe('');
    expect(formatDuration('PT30S')).toBe('1 min');
    expect(formatDuration('15')).toBe('15 min');
    expect(formatDuration('overnight')).toBe('overnight');
    expect(formatDuration(undefined)).toBe('');
  });

  it('formats yield from strings, numbers and arrays', () => {
    expect(formatYield('4')).toBe('Serves 4');
    expect(formatYield(6)).toBe('Serves 6');
    expect(formatYield(['4', '4 servings'])).toBe('4 servings');
    expect(formatYield(['12 cookies'])).toBe('12 cookies');
    expect(formatYield([])).toBe('');
  });

  it('picks the best image from strings, arrays and ImageObjects', () => {
    const base = 'https://ex.com/r/pie/';
    expect(pickImage('/img/a.jpg', base)).toBe('https://ex.com/img/a.jpg');
    expect(pickImage(['https://ex.com/a.jpg?resize=500%2C500', 'https://ex.com/a.jpg'], base)).toBe(
      'https://ex.com/a.jpg',
    );
    expect(
      pickImage(
        [
          { '@type': 'ImageObject', url: 'https://ex.com/s.jpg', width: 300, height: 200 },
          { '@type': 'ImageObject', url: 'https://ex.com/l.jpg', width: '1200', height: '800' },
        ],
        base,
      ),
    ).toBe('https://ex.com/l.jpg');
    expect(pickImage({ '@type': 'ImageObject', contentUrl: 'https://ex.com/c.jpg' }, base)).toBe(
      'https://ex.com/c.jpg',
    );
    expect(pickImage('javascript:alert(1)', base)).toBeNull();
    expect(pickImage('data:image/png;base64,AAAA', base)).toBeNull();
    expect(pickImage(undefined, base)).toBeNull();
  });

  it('falls back to og:image when the recipe has no image', () => {
    const html = ld(
      { '@type': 'Recipe', name: 'T', recipeIngredient: ['1 egg'] },
      '<meta property="og:image" content="/social.jpg">',
    );
    expect(parseRecipePage(html, 'https://ex.com/r/')!.recipe.imageUrl).toBe(
      'https://ex.com/social.jpg',
    );
  });

  it('turns categories and keywords into deduped, capped, short categories', () => {
    const many = Array.from({ length: 14 }, (_, i) => `tag${String(i)}`).join(', ');
    const html = ld({
      '@type': 'Recipe',
      name: 'Pie',
      recipeIngredient: ['1 egg'],
      recipeCategory: ['Dessert', 'dessert'],
      keywords: `Pie, Baking, baking, ${'x'.repeat(40)}, ${many}`,
    });
    const cats = parseRecipePage(html, page('x'))!.recipe.categories;
    expect(cats.slice(0, 3)).toEqual(['Dessert', 'Baking', 'tag0']);
    expect(cats).toHaveLength(10);
    expect(cats.every((c) => c.length <= 30)).toBe(true);
  });

  it('writes nutrition lines and ignores author, ratings and reviews', () => {
    const html = ld({
      '@type': 'Recipe',
      name: 'T',
      author: { name: 'Someone' },
      recipeIngredient: ['1 egg'],
      nutrition: {
        '@type': 'NutritionInformation',
        calories: '200 kcal',
        proteinContent: '9 g',
        fatContent: '',
      },
      aggregateRating: { ratingValue: 5 },
    });
    const r = parseRecipePage(html, page('x'))!.recipe;
    expect(r.nutrition).toBe('Calories: 200 kcal\nProtein: 9 g');
  });

  it('survives broken JSON-LD blocks and a block with raw line breaks', () => {
    const good =
      '{"@type":"Recipe","name":"Soup","recipeIngredient":["1 onion"],"description":"line one\nline two"}';
    const html = `<script type="application/ld+json">{oops</script><script type='application/ld+json'>${good}</script>`;
    const r = parseRecipePage(html, page('x'))!.recipe;
    expect(r.title).toBe('Soup');
    expect(r.description).toBe('line one line two');
  });

  it('rejects a Recipe with no title, or neither ingredients nor steps', () => {
    expect(
      parseRecipePage(ld({ '@type': 'Recipe', recipeIngredient: ['1 egg'] }), page('x')),
    ).toBeNull();
    expect(parseRecipePage(ld({ '@type': 'Recipe', name: 'Video only' }), page('x'))).toBeNull();
  });

  it('caps long fields', () => {
    const html = ld({
      '@type': 'Recipe',
      name: 'N'.repeat(300),
      description: 'D'.repeat(5000),
      recipeIngredient: Array.from({ length: 300 }, (_, i) => `${String(i)} thing`),
      recipeInstructions: Array.from({ length: 400 }, () => 'S'.repeat(100)),
    });
    const r = parseRecipePage(html, page('x'))!.recipe;
    expect(r.title).toHaveLength(120);
    expect(r.description.length).toBeLessThanOrEqual(2000);
    expect(r.ingredients.split('\n').length).toBeLessThanOrEqual(200);
    expect(r.instructions.length).toBeLessThanOrEqual(20_000);
  });
});

describe('microdata fallback', () => {
  const html = `<div itemscope itemtype="http://schema.org/Recipe">
    <h1 itemprop="name">Banana bread</h1>
    <img itemprop="image" src="/b.jpg">
    <meta itemprop="recipeYield" content="8">
    <time itemprop="prepTime" datetime="PT10M">10 min</time>
    <time itemprop="cookTime" datetime="PT1H">1 hour</time>
    <span itemprop="recipeCategory">Baking</span>
    <ul><li itemprop="recipeIngredient">3 ripe bananas</li><li itemprop="recipeIngredient">2 cups flour</li></ul>
    <div itemprop="recipeInstructions"><ol><li>Mash &amp; mix.</li><li>Bake.</li></ol></div>
    <div itemprop="nutrition" itemscope><span itemprop="calories">250 kcal</span></div>
  </div>`;

  it('reads itemprop values', () => {
    const got = parseRecipePage(html, 'https://ex.com/bread/');
    expect(got?.method).toBe('microdata');
    expect(got?.recipe).toMatchObject({
      title: 'Banana bread',
      yield: 'Serves 8',
      prepTime: '10 min',
      cookTime: '1 hr',
      categories: ['Baking'],
      ingredients: '3 ripe bananas\n2 cups flour',
      instructions: 'Mash & mix.\n\nBake.',
      nutrition: 'Calories: 250 kcal',
      imageUrl: 'https://ex.com/b.jpg',
    });
  });

  it('returns null for a page with no recipe markup', () => {
    expect(
      parseRecipePage('<html><body><h1>Hello</h1><p>No recipe</p></body></html>', page('x')),
    ).toBeNull();
  });
});

describe('text helpers', () => {
  it('decodes entities and strips tags', () => {
    expect(decodeEntities('Saut&eacute; &amp; &#8211; &#x2019;s &frac12; &bogus; &#0;')).toBe(
      'Sauté & – ’s ½ &bogus; ',
    );
    expect(
      textOf('<p>1 <b>cup</b>,&nbsp;<a href="#">flour</a>, sifted</p><script>x()</script>'),
    ).toBe('1 cup, flour, sifted');
    expect(textLines('<p>One</p><p>Two<br>Three</p><!-- c -->')).toBe('One\nTwo\nThree');
  });
});
