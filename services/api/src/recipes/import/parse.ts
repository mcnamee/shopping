/**
 * Recipe page parser for the website importer (D-133). Pure: HTML in, plain-text recipe
 * fields out, shaped for the existing recipe editor (free-text times and yield, `#` heading
 * lines in ingredients and instructions). Order of attempts: schema.org JSON-LD, then
 * microdata; the caller falls back to the AI pass (ai.ts) when this returns null.
 */
import { RECIPE_LIMITS } from '@trolley/core';
import {
  absoluteHttpUrl,
  attrOf,
  decodeEntities,
  metaContent,
  spaceControls,
  textLines,
  textOf,
} from './html';

export interface ImportedRecipe {
  title: string;
  description: string;
  categories: string[];
  yield: string;
  prepTime: string;
  cookTime: string;
  totalTime: string;
  ingredients: string;
  instructions: string;
  notes: string;
  nutrition: string;
  /** Best photo address on the page, absolute http(s), or null. */
  imageUrl: string | null;
}

export type ImportMethod = 'jsonld' | 'microdata' | 'ai';

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);

// ------------------------------------------------------------------ small converters

function cut(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, max).trim();
}

/** Truncate a multi-line text at a line boundary so no line is cut in half. */
function cutLines(lines: string[], maxLines: number, maxChars: number): string {
  const out: string[] = [];
  let size = 0;
  for (const line of lines.slice(0, maxLines)) {
    const add = line.length + (out.length ? 1 : 0);
    if (size + add > maxChars) break;
    size += add;
    out.push(line);
  }
  return out.join('\n');
}

function cutParagraphs(paras: string[], maxChars: number): string {
  const out: string[] = [];
  let size = 0;
  for (const p of paras) {
    const add = p.length + (out.length ? 2 : 0);
    if (size + add > maxChars) break;
    size += add;
    out.push(p);
  }
  return out.join('\n\n');
}

function asStrings(v: unknown): string[] {
  if (typeof v === 'string') return [v];
  if (typeof v === 'number') return [String(v)];
  if (Array.isArray(v)) return v.flatMap(asStrings);
  return [];
}

/** "PT1H20M" -> "1 hr 20 min". Plain text is kept (<= 30 chars); bare minutes get "min". */
export function formatDuration(v: unknown): string {
  const raw = asStrings(v)[0]?.trim() ?? '';
  if (!raw) return '';
  const m =
    /^P(?:(\d+(?:\.\d+)?)W)?(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i.exec(
      raw,
    );
  if (m && raw.length > 1) {
    const [w, d, h, mi, s] = [m[1], m[2], m[3], m[4], m[5]].map((x) => (x ? Number(x) : 0)) as [
      number,
      number,
      number,
      number,
      number,
    ];
    const total = Math.round(w * 10080 + d * 1440 + h * 60 + mi + s / 60);
    if (total <= 0) return '';
    const hours = Math.floor(total / 60);
    const mins = total % 60;
    return [hours ? `${String(hours)} hr` : '', mins ? `${String(mins)} min` : '']
      .filter(Boolean)
      .join(' ');
  }
  const text = textOf(raw);
  if (/^\d+$/.test(text)) return `${text} min`;
  return cut(text, RECIPE_LIMITS.time);
}

/** recipeYield may be "4", 4, ["4", "4 servings"]: prefer wording, else "Serves N". */
export function formatYield(v: unknown): string {
  const items = asStrings(v).map(textOf).filter(Boolean);
  if (items.length === 0) return '';
  const wordy = items.find((i) => /[a-z]/i.test(i));
  const pick = wordy ?? (items[0] as string);
  return cut(/^\d+(?:\s*[-–]\s*\d+)?$/.test(pick) ? `Serves ${pick}` : pick, RECIPE_LIMITS.yield);
}

function categoriesOf(rec: Rec, title: string): string[] {
  const parts = [...asStrings(rec.recipeCategory), ...asStrings(rec.keywords)]
    .flatMap((s) => textOf(s).split(','))
    .map((s) => s.trim());
  const seen = new Set<string>([title.toLowerCase()]);
  const out: string[] = [];
  for (const p of parts) {
    if (p.length < 1 || p.length > RECIPE_LIMITS.category) continue;
    const k = p.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(p);
    if (out.length >= RECIPE_LIMITS.categories) break;
  }
  return out;
}

const RESIZED =
  /[?&](?:resize|w|h|width|height|fit|crop|quality)=|[-_]\d{2,4}x\d{2,4}\.[a-z]+(?:$|\?)/i;

/** image: string | string[] | ImageObject | ImageObject[] -> the largest or least-resized URL. */
export function pickImage(v: unknown, base: string): string | null {
  const cands: Array<{ url: string; area: number }> = [];
  const visit = (x: unknown, depth: number): void => {
    if (depth > 3) return;
    if (typeof x === 'string') {
      const url = absoluteHttpUrl(decodeEntities(x), base);
      if (url) cands.push({ url, area: 0 });
    } else if (Array.isArray(x)) {
      x.forEach((y) => visit(y, depth + 1));
    } else if (isRec(x)) {
      const raw = [x.url, x.contentUrl, x['@id']].find((u): u is string => typeof u === 'string');
      const url = raw ? absoluteHttpUrl(decodeEntities(raw), base) : null;
      if (url) {
        const area =
          (Number.parseInt(String(x.width ?? ''), 10) || 0) *
          (Number.parseInt(String(x.height ?? ''), 10) || 0);
        cands.push({ url, area });
      } else if (x.image !== undefined) visit(x.image, depth + 1);
    }
  };
  visit(v, 0);
  const usable = cands.filter((c) => c.url.length <= RECIPE_LIMITS.sourceUrl);
  if (usable.length === 0) return null;
  const sized = usable.filter((c) => c.area > 0).sort((a, b) => b.area - a.area);
  if (sized[0]) return sized[0].url;
  return (usable.find((c) => !RESIZED.test(c.url)) ?? usable[0])?.url ?? null;
}

const noHash = (s: string) => s.replace(/^#+\s*/, '').trim();
const headingText = (s: string) => noHash(textOf(s)).replace(/\s*:\s*$/, '');

function ingredientLines(rec: Rec): string[] {
  const raw = rec.recipeIngredient ?? rec.ingredients;
  const items = typeof raw === 'string' ? textLines(raw).split('\n') : asStrings(raw).map(textOf);
  return items.map(noHash).filter(Boolean);
}

type Block = { heading: string } | { step: string };

function collectSteps(v: unknown, out: Block[], depth = 0): void {
  if (depth > 5 || v === undefined || v === null) return;
  if (typeof v === 'string') {
    for (const line of textLines(v).split('\n')) {
      const step = noHash(line);
      if (step) out.push({ step });
    }
  } else if (Array.isArray(v)) {
    v.forEach((x) => collectSteps(x, out, depth + 1));
  } else if (isRec(v)) {
    const type = asStrings(v['@type']).join(' ').toLowerCase();
    const children = v.itemListElement;
    if ((type.includes('section') || type.includes('itemlist')) && children !== undefined) {
      const name = typeof v.name === 'string' ? headingText(v.name) : '';
      if (name) out.push({ heading: name });
      collectSteps(children, out, depth + 1);
      return;
    }
    const text = typeof v.text === 'string' ? v.text : typeof v.name === 'string' ? v.name : '';
    if (text) collectSteps(text, out, depth + 1);
    else if (children !== undefined) collectSteps(children, out, depth + 1);
  }
}

function blocksToText(blocks: Block[]): string {
  // A heading with nothing after it, or two headings in a row, is noise.
  const kept = blocks.filter((b, i) => {
    if (!('heading' in b)) return true;
    const next = blocks[i + 1];
    return next !== undefined && 'step' in next;
  });
  return cutParagraphs(
    kept.map((b) => ('heading' in b ? `# ${b.heading}` : b.step)),
    RECIPE_LIMITS.instructions,
  );
}

const NUTRITION_LABELS: Array<[string, string]> = [
  ['calories', 'Calories'],
  ['servingSize', 'Serving size'],
  ['carbohydrateContent', 'Carbohydrates'],
  ['sugarContent', 'Sugar'],
  ['fiberContent', 'Fibre'],
  ['proteinContent', 'Protein'],
  ['fatContent', 'Fat'],
  ['saturatedFatContent', 'Saturated fat'],
  ['unsaturatedFatContent', 'Unsaturated fat'],
  ['transFatContent', 'Trans fat'],
  ['cholesterolContent', 'Cholesterol'],
  ['sodiumContent', 'Sodium'],
];

function nutritionText(v: unknown): string {
  if (typeof v === 'string') return cut(textOf(v), RECIPE_LIMITS.nutrition);
  if (!isRec(v)) return '';
  const lines: string[] = [];
  for (const [key, label] of NUTRITION_LABELS) {
    const val = asStrings(v[key]).map(textOf).find(Boolean);
    if (val) lines.push(`${label}: ${val}`);
  }
  return cutLines(lines, 20, RECIPE_LIMITS.nutrition);
}

// ------------------------------------------------------------------ record -> recipe

function fromRecord(rec: Rec, base: string): ImportedRecipe | null {
  const title = cut(textOf(asStrings(rec.name)[0] ?? ''), RECIPE_LIMITS.title);
  const lines = ingredientLines(rec);
  const blocks: Block[] = [];
  collectSteps(rec.recipeInstructions, blocks);
  const instructions = blocksToText(blocks);
  if (!title || (lines.length === 0 && !instructions)) return null;
  return {
    title,
    description: cut(
      textLines(asStrings(rec.description)[0] ?? '').replace(/\n+/g, ' '),
      RECIPE_LIMITS.description,
    ),
    categories: categoriesOf(rec, title),
    yield: formatYield(rec.recipeYield),
    prepTime: formatDuration(rec.prepTime),
    cookTime: formatDuration(rec.cookTime),
    totalTime: formatDuration(rec.totalTime),
    ingredients: cutLines(lines, RECIPE_LIMITS.ingredientLines, RECIPE_LIMITS.ingredientChars),
    instructions,
    notes: '',
    nutrition: nutritionText(rec.nutrition),
    imageUrl: pickImage(rec.image, base),
  };
}

// ------------------------------------------------------------------ JSON-LD

const LD_RE =
  /<script\b[^>]*\btype\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script\s*>/gi;

function parseLdJson(raw: string): unknown {
  const text = raw
    .replace(/^\s*<!--/, '')
    .replace(/-->\s*$/, '')
    .replace(/^\s*\/\*<!\[CDATA\[\*\/|\/\*\]\]>\*\/\s*$/g, '');
  try {
    return JSON.parse(text) as unknown;
  } catch {
    try {
      // Raw line breaks inside strings are the usual breakage.
      return JSON.parse(spaceControls(text)) as unknown;
    } catch {
      return undefined;
    }
  }
}

function isRecipeType(t: unknown): boolean {
  return asStrings(t).some((x) => /(^|[/#])recipe$/i.test(x.trim()));
}

function findRecipes(node: unknown, out: Rec[], depth = 0): void {
  if (depth > 6 || out.length > 20) return;
  if (Array.isArray(node)) {
    node.forEach((n) => findRecipes(n, out, depth + 1));
  } else if (isRec(node)) {
    if (isRecipeType(node['@type'])) out.push(node);
    if (node['@graph'] !== undefined) findRecipes(node['@graph'], out, depth + 1);
    for (const k of ['mainEntity', 'mainEntityOfPage', 'hasPart', 'itemListElement', 'item']) {
      if (node[k] !== undefined) findRecipes(node[k], out, depth + 1);
    }
  }
}

function jsonLdRecipes(html: string): Rec[] {
  const out: Rec[] = [];
  LD_RE.lastIndex = 0;
  for (let m = LD_RE.exec(html); m; m = LD_RE.exec(html)) {
    findRecipes(parseLdJson(m[1] ?? ''), out);
  }
  return out;
}

// ------------------------------------------------------------------ WP Recipe Maker

interface Wprm {
  ingredients: string | null;
  instructions: string | null;
  notes: string;
}

const WPRM_CONTAINER = /class="[^"]*wprm-recipe-ingredients-container/g;

function groupsOf(
  region: string,
  groupRe: RegExp,
  itemRe: RegExp,
  itemText: (inner: string) => string,
): Block[] {
  const starts: number[] = [];
  groupRe.lastIndex = 0;
  for (let m = groupRe.exec(region); m; m = groupRe.exec(region)) starts.push(m.index);
  const blocks: Block[] = [];
  starts.forEach((s, i) => {
    const group = region.slice(s, starts[i + 1] ?? region.length);
    const name =
      /class="[^"]*wprm-recipe-group-name[^"]*"[^>]*>([\s\S]*?)<\/(?:h\d|span|div|p)>/i.exec(group);
    const heading = name ? headingText(name[1] ?? '') : '';
    if (heading) blocks.push({ heading });
    const re = new RegExp(itemRe.source, 'gi');
    for (let li = re.exec(group); li; li = re.exec(group)) {
      const step = itemText(li[1] ?? '');
      if (step) blocks.push({ step });
    }
  });
  return blocks;
}

function ingredientItem(inner: string): string {
  const part = (kind: string): string => {
    const m = new RegExp(
      `<span[^>]*class="[^"]*wprm-recipe-ingredient-${kind}\\b[^"]*"[^>]*>([\\s\\S]*?)</span>`,
      'i',
    ).exec(inner);
    return m ? textOf(m[1] ?? '') : '';
  };
  const main = [part('amount'), part('unit'), part('name')].filter(Boolean).join(' ');
  const notes = part('notes');
  if (!main && !notes) return '';
  const joined = !notes ? main : /^[,;]/.test(notes) ? `${main}${notes}` : `${main} ${notes}`;
  return noHash(joined);
}

function parseWprm(html: string): Wprm | null {
  WPRM_CONTAINER.lastIndex = 0;
  const first = WPRM_CONTAINER.exec(html);
  if (!first) return null;
  const second = WPRM_CONTAINER.exec(html);
  const region = html.slice(first.index, second ? second.index : html.length);
  const iEnd = region.search(/wprm-recipe-instructions-container/);
  const ingRegion = iEnd === -1 ? region : region.slice(0, iEnd);
  const insRegion = iEnd === -1 ? '' : region.slice(iEnd);

  const ing = groupsOf(
    ingRegion,
    /<div[^>]*class="[^"]*wprm-recipe-ingredient-group/g,
    /<li\b[^>]*class="(?:[^"]*\s)?wprm-recipe-ingredient(?:\s[^"]*)?"[^>]*>([\s\S]*?)<\/li>/,
    ingredientItem,
  );
  const ingHeadings = ing.some((b) => 'heading' in b);
  const ingredients =
    ing.some((b) => 'step' in b) && ingHeadings
      ? cutLines(
          ing.map((b) => ('heading' in b ? `# ${b.heading}` : b.step)),
          RECIPE_LIMITS.ingredientLines + 20,
          RECIPE_LIMITS.ingredientChars,
        )
      : null;

  const ins = groupsOf(
    insRegion,
    /<div[^>]*class="[^"]*wprm-recipe-instruction-group/g,
    /<li\b[^>]*class="(?:[^"]*\s)?wprm-recipe-instruction(?:\s[^"]*)?"[^>]*>([\s\S]*?)<\/li>/,
    (inner) => noHash(textOf(inner.replace(/<div[^>]*wprm-spacer[^>]*><\/div>/gi, ' '))),
  );
  const instructions = ins.some((b) => 'heading' in b) ? blocksToText(ins) || null : null;

  const notesMatch = /class="wprm-recipe-notes"[^>]*>([\s\S]*?)<\/div>\s*(?:<\/div>|$)/i.exec(
    region,
  );
  const notes = notesMatch
    ? cutParagraphs(
        textLines(
          (notesMatch[1] ?? '')
            .replace(/<div[^>]*wprm-spacer[^>]*><\/div>/gi, '')
            .replace(/<span[^>]*display:\s*block[^>]*>/gi, '<p>'),
        ).split('\n'),
        RECIPE_LIMITS.notes,
      )
    : '';
  return { ingredients, instructions, notes };
}

// ------------------------------------------------------------------ microdata

function microdataRecord(html: string): Rec | null {
  const start = /itemtype\s*=\s*["']https?:\/\/schema\.org\/Recipe["']/i.exec(html);
  if (!start) return null;
  const scope = html.slice(start.index);
  const rec: Record<string, unknown[]> = {};
  const add = (k: string, v: string) => {
    if (v) (rec[k] ??= []).push(v);
  };
  const re = /<([a-z0-9]+)\b([^>]*\bitemprop\s*=\s*["']([^"']+)["'][^>]*)>/gi;
  for (let m = re.exec(scope); m; m = re.exec(scope)) {
    const tag = (m[1] as string).toLowerCase();
    const attrs = m[2] as string;
    const prop = (m[3] as string).trim().split(/\s+/)[0] as string;
    if (tag === 'meta') add(prop, attrOf(attrs, 'content') ?? '');
    else if (tag === 'img') add(prop, attrOf(attrs, 'src') ?? attrOf(attrs, 'data-src') ?? '');
    else if (tag === 'link') add(prop, attrOf(attrs, 'href') ?? '');
    else {
      const dt = tag === 'time' ? attrOf(attrs, 'datetime') : null;
      const content = attrOf(attrs, 'content');
      if (dt || content) {
        add(prop, dt ?? content ?? '');
        continue;
      }
      const close = scope.toLowerCase().indexOf(`</${tag}`, m.index + m[0].length);
      const inner = scope.slice(m.index + m[0].length, close === -1 ? undefined : close);
      add(prop, prop === 'recipeInstructions' || prop === 'description' ? inner : textOf(inner));
    }
  }
  const nutrition: Rec = {};
  for (const [key] of NUTRITION_LABELS) if (rec[key]?.[0]) nutrition[key] = rec[key]?.[0];
  return {
    name: rec.name,
    description: rec.description,
    image: rec.image,
    recipeYield: rec.recipeYield,
    prepTime: rec.prepTime,
    cookTime: rec.cookTime,
    totalTime: rec.totalTime,
    recipeCategory: rec.recipeCategory,
    keywords: rec.keywords,
    recipeIngredient: rec.recipeIngredient ?? rec.ingredients,
    recipeInstructions: rec.recipeInstructions,
    nutrition,
  };
}

// ------------------------------------------------------------------ entry points

/** Fields a page's own markup can add on top of its JSON-LD (WPRM groups and notes). */
function applyWprm(r: ImportedRecipe, html: string): ImportedRecipe {
  const w = parseWprm(html);
  if (!w) return r;
  return {
    ...r,
    ingredients: w.ingredients ?? r.ingredients,
    instructions: /^# /m.test(r.instructions) ? r.instructions : (w.instructions ?? r.instructions),
    notes: w.notes || r.notes,
  };
}

export function parseRecipePage(
  html: string,
  pageUrl: string,
): { recipe: ImportedRecipe; method: 'jsonld' | 'microdata' } | null {
  const candidates = jsonLdRecipes(html)
    .map((r) => fromRecord(r, pageUrl))
    .filter((r): r is ImportedRecipe => r !== null);
  // A page may carry several (a roundup, a video); the fullest one is the page's recipe.
  candidates.sort(
    (a, b) =>
      b.ingredients.length + b.instructions.length - (a.ingredients.length + a.instructions.length),
  );
  const ld = candidates[0];
  const og = () => {
    const m = metaContent(html, 'og:image') ?? metaContent(html, 'twitter:image');
    return m ? absoluteHttpUrl(m, pageUrl) : null;
  };
  if (ld) {
    const withWprm = applyWprm(ld, html);
    return { recipe: { ...withWprm, imageUrl: withWprm.imageUrl ?? og() }, method: 'jsonld' };
  }
  const rec = microdataRecord(html);
  const micro = rec ? fromRecord(rec, pageUrl) : null;
  if (micro) return { recipe: { ...micro, imageUrl: micro.imageUrl ?? og() }, method: 'microdata' };
  return null;
}

export const AI_PAGE_TEXT_MAX_CHARS = 14_000;

/** Cleaned visible text of the page's main content, for the AI fallback. */
export function pageTextForAi(html: string): string {
  let body = html.replace(
    /<(nav|header|footer|aside|form|button|select)\b[\s\S]*?<\/\1\s*>/gi,
    ' ',
  );
  const main = /<(main|article)\b[\s\S]*?<\/\1\s*>/i.exec(body);
  if (main && main[0].length > 800) body = main[0];
  return textLines(body).slice(0, AI_PAGE_TEXT_MAX_CHARS);
}

/** <title> or og:title, for the AI prompt. */
export function pageTitle(html: string): string {
  return cut(
    textOf(
      metaContent(html, 'og:title') ?? /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '',
    ),
    200,
  );
}

export function pageImage(html: string, pageUrl: string): string | null {
  const m = metaContent(html, 'og:image') ?? metaContent(html, 'twitter:image');
  return m ? absoluteHttpUrl(m, pageUrl) : null;
}
