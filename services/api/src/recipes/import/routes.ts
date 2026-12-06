/**
 * Recipe import from a website (D-133): POST /recipes/import-url and the image proxy
 * GET /recipes/import-image. Nothing is saved here: the client opens the normal recipe
 * editor prefilled with the result and saves with the normal create.
 */
import {
  storeToday,
  type RecipeImportDraft,
  type RecipeImportFailReason,
  type RecipeImportResponse,
} from '@trolley/core';
import { fail, HttpFailure, json, readJsonBody, type HttpResult } from '../../http';
import type { AuthedRequest, RouteTable } from '../../router';
import type { AiTextModel } from '../../suggestions/bedrock';
import type { RecipeStore } from '../store';
import { buildImportPrompt, parseImportReply } from './ai';
import {
  pageImage,
  pageTextForAi,
  pageTitle,
  parseRecipePage,
  type ImportedRecipe,
  type ImportMethod,
} from './parse';
import { SafeFetchError, vetUrl, type FetchFailure, type SafeGet } from './safe-fetch';
import type { ImportStore } from './store';

export interface ImportDeps {
  recipes: Pick<RecipeStore, 'summaries'>;
  store: ImportStore;
  get: SafeGet;
  /** Null: no AI fallback. */
  ai: AiTextModel | null;
  aiTimeoutMs: number;
  /** https origin for the User-Agent. */
  origin: string;
  now: () => Date;
  warn?: (entry: Record<string, unknown>) => void;
}

export const IMPORT_HTML_MAX_BYTES = 3 * 1024 * 1024;
/** API Gateway and Lambda cap a response at 6 MB; base64 adds a third. */
export const IMPORT_IMAGE_MAX_BYTES = 4 * 1000 * 1000;
export const IMPORT_AI_TIMEOUT_MS = 8000;
export const IMPORT_RATE_LIMIT_MESSAGE = "You've used today's recipe imports - try again tomorrow.";
export const NO_RECIPE_MESSAGE = "We couldn't find a recipe on that page";

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif']);

const MESSAGES: Record<FetchFailure, string> = {
  ADDRESS_NOT_ALLOWED: "That web address isn't one we can import from.",
  SITE_BLOCKED: 'That website blocked us from reading the page.',
  TIMEOUT: 'That website took too long to answer. Try again in a moment.',
  FETCH_FAILED: "We couldn't reach that page.",
  TOO_LARGE: 'That page is too large to import.',
  NOT_HTML: "That address isn't a web page.",
};

class AiTimeout extends Error {
  override name = 'AiTimeout';
}

const defaultWarn = (entry: Record<string, unknown>) =>
  console.warn(JSON.stringify({ level: 'warn', ...entry }));

function importFailed(reason: RecipeImportFailReason, message: string): never {
  throw new HttpFailure(
    json(reason === 'TIMEOUT' ? 504 : 422, { code: 'IMPORT_FAILED', reason, message }),
  );
}

/** Address identity for the duplicate check: ignores scheme, www, tracking, order, slash. */
export function normaliseSourceUrl(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  const params = [...u.searchParams.entries()]
    .filter(([k]) => !/^(utm_|fbclid$|gclid$|mc_|ref$|igshid$)/i.test(k))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  const path = u.pathname.replace(/\/+$/, '');
  return `${host}${path}${params ? `?${params}` : ''}`;
}

function failFrom(err: unknown): never {
  if (err instanceof SafeFetchError) importFailed(err.reason, MESSAGES[err.reason]);
  throw err;
}

export function createRecipeImportRoutes(getDeps: () => ImportDeps): RouteTable {
  const hhOf = (req: AuthedRequest) => req.household.householdId;
  const userAgent = (d: ImportDeps) => `TrolleyRecipeImporter/1.0 (+${d.origin})`;

  async function aiRecipe(d: ImportDeps, html: string): Promise<ImportedRecipe | null> {
    const warn = d.warn ?? defaultWarn;
    if (!d.ai) return null;
    const pageText = pageTextForAi(html);
    if (pageText.length < 200) return null;
    const prompt = buildImportPrompt(pageTitle(html), pageText);
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const started = Date.now();
    try {
      const text = await Promise.race([
        d.ai(prompt, controller.signal),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(new AiTimeout());
          }, d.aiTimeoutMs);
        }),
      ]);
      const parsed = parseImportReply(text, pageText);
      if (!parsed.ok) {
        warn({ msg: 'recipe_import_ai_fallback', reason: parsed.reason, ms: Date.now() - started });
        return null;
      }
      return parsed.recipe;
    } catch (err) {
      // Error name only: never page text, prompts or model output in logs.
      warn({
        msg: 'recipe_import_ai_fallback',
        reason: err instanceof AiTimeout ? 'timeout' : 'error',
        error: err instanceof Error ? err.name : typeof err,
        ms: Date.now() - started,
      });
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function findDuplicate(d: ImportDeps, hh: string, ...urls: string[]) {
    const wanted = new Set(urls.map(normaliseSourceUrl).filter((u): u is string => u !== null));
    if (wanted.size === 0) return null;
    const all = await d.recipes.summaries(hh);
    const hit = all.find((r) => {
      const n = r.sourceUrl ? normaliseSourceUrl(r.sourceUrl) : null;
      return n !== null && wanted.has(n);
    });
    return hit ? { id: hit.id, title: hit.title } : null;
  }

  async function importUrl(req: AuthedRequest): Promise<HttpResult> {
    const d = getDeps();
    const hh = hhOf(req);
    const body = readJsonBody(req.event);
    const o = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
    let raw = typeof o.url === 'string' ? o.url.trim() : '';
    if (!raw) return fail.validation('Paste the web address of a recipe', 'url');
    if (raw.length > 2000) return fail.validation('That web address is too long', 'url');
    if (!/^[a-z][a-z0-9+.-]*:/i.test(raw)) raw = `https://${raw}`;
    let url: URL;
    try {
      url = vetUrl(raw);
    } catch (err) {
      if (err instanceof SafeFetchError && /^(Not a valid|Only http)/.test(err.message)) {
        return fail.validation('Enter a web address starting with http:// or https://', 'url');
      }
      return failFrom(err);
    }
    const force = o.force === true;

    if (!force) {
      const duplicate = await findDuplicate(d, hh, url.toString());
      if (duplicate) {
        return json(200, {
          recipe: null,
          imageUrl: null,
          method: null,
          duplicate,
        } satisfies RecipeImportResponse);
      }
    }

    const now = d.now();
    if (!(await d.store.consumeRun(hh, storeToday(now), now.getTime()))) {
      return fail.rateLimited(IMPORT_RATE_LIMIT_MESSAGE);
    }

    let page;
    try {
      page = await d.get(url.toString(), {
        userAgent: userAgent(d),
        accept: 'text/html,application/xhtml+xml',
        allow: (t) => t === 'text/html' || t === 'application/xhtml+xml',
        maxBytes: IMPORT_HTML_MAX_BYTES,
      });
    } catch (err) {
      return failFrom(err);
    }
    const html = page.body.toString('utf8');
    const finalUrl = page.url.toString();

    let recipe: ImportedRecipe | null = null;
    let method: ImportMethod | null = null;
    const parsed = parseRecipePage(html, finalUrl);
    if (parsed) {
      recipe = parsed.recipe;
      method = parsed.method;
    } else {
      recipe = await aiRecipe(d, html);
      if (recipe) {
        method = 'ai';
        recipe = { ...recipe, imageUrl: pageImage(html, finalUrl) };
      }
    }
    if (!recipe || !method) importFailed('NO_RECIPE', NO_RECIPE_MESSAGE);

    const { imageUrl, ...fields } = recipe;
    const sourceUrl = finalUrl.length <= 2000 ? finalUrl : url.toString();
    const draft: RecipeImportDraft = {
      ...fields,
      sourceUrl: sourceUrl.length <= 2000 ? sourceUrl : '',
    };
    const duplicate = force ? null : await findDuplicate(d, hh, sourceUrl);
    if (imageUrl) await d.store.allowImage(hh, imageUrl, now.getTime());
    return json(200, { recipe: draft, imageUrl, method, duplicate } satisfies RecipeImportResponse);
  }

  async function importImage(req: AuthedRequest): Promise<HttpResult> {
    const d = getDeps();
    const raw = req.event.queryStringParameters?.url ?? '';
    if (!raw || raw.length > 2000) return fail.validation('Missing image address', 'url');
    // Only an address this household's recent import returned (never an open proxy).
    if (!(await d.store.imageAllowed(hhOf(req), raw, d.now().getTime()))) return fail.notFound();
    let img;
    try {
      img = await d.get(raw, {
        userAgent: userAgent(d),
        accept: 'image/avif,image/webp,image/jpeg,image/png,image/*;q=0.8',
        allow: (t) => IMAGE_TYPES.has(t),
        wrongTypeReason: 'NOT_HTML',
        maxBytes: IMPORT_IMAGE_MAX_BYTES,
      });
    } catch (err) {
      if (err instanceof SafeFetchError && err.reason === 'NOT_HTML') {
        return importFailed('NOT_HTML', "That address isn't an image.");
      }
      return failFrom(err);
    }
    return {
      statusCode: 200,
      isBase64Encoded: true,
      headers: {
        'content-type': img.mediaType,
        'cache-control': 'private, max-age=1800',
        'x-content-type-options': 'nosniff',
      },
      body: img.body.toString('base64'),
    };
  }

  const r = (handler: (req: AuthedRequest) => Promise<HttpResult>) => ({
    auth: true as const,
    handler,
  });
  return {
    'POST /api/recipes/import-url': r(importUrl),
    'GET /api/recipes/import-image': r(importImage),
  };
}
