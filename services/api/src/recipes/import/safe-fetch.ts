/**
 * Server-side fetch with SSRF protection for the recipe importer (D-133). Every hop (the
 * first request and each of at most 3 redirects) is checked the same way: http(s) only,
 * ports 80/443 only, no credentials in the address, no private host names, and every
 * address the name resolves to must be public. The request is then pinned to one of the
 * checked addresses, so a second DNS answer cannot swap in a private one (rebinding). One
 * deadline covers the whole chain; the body is capped while it streams (after any
 * gzip/brotli decoding).
 */
import { lookup as dnsLookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import { isForbiddenHostname, isPublicIp } from './ip';

export type FetchFailure =
  'ADDRESS_NOT_ALLOWED' | 'SITE_BLOCKED' | 'TIMEOUT' | 'FETCH_FAILED' | 'TOO_LARGE' | 'NOT_HTML';

export class SafeFetchError extends Error {
  override name = 'SafeFetchError';
  constructor(
    public readonly reason: FetchFailure,
    message: string,
  ) {
    super(message);
  }
}

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

export interface RawResponse {
  status: number;
  headers: Record<string, string | undefined>;
  body: AsyncIterable<Uint8Array>;
  destroy(): void;
}

/** The two things that touch the network; tests replace them. */
export interface NetDeps {
  lookup(host: string): Promise<ResolvedAddress[]>;
  request(req: {
    url: URL;
    ip: ResolvedAddress;
    headers: Record<string, string>;
    signal: AbortSignal;
  }): Promise<RawResponse>;
}

export interface SafeGetOptions {
  userAgent: string;
  accept: string;
  /** Accepted content types, lower-case media type without parameters. */
  allow: (mediaType: string) => boolean;
  /** Reason when `allow` says no. */
  wrongTypeReason?: FetchFailure;
  maxBytes: number;
  timeoutMs?: number;
  maxRedirects?: number;
}

export interface SafeGetResult {
  /** Final address after redirects. */
  url: URL;
  mediaType: string;
  body: Buffer;
}

export type SafeGet = (rawUrl: string, opts: SafeGetOptions) => Promise<SafeGetResult>;

export const FETCH_TIMEOUT_MS = 8000;
export const MAX_REDIRECTS = 3;
const ALLOWED_PORTS = new Set(['', '80', '443']);

/** Parse and vet an address (no network). Throws SafeFetchError. */
export function vetUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SafeFetchError('ADDRESS_NOT_ALLOWED', 'Not a valid web address');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new SafeFetchError('ADDRESS_NOT_ALLOWED', 'Only http and https addresses are allowed');
  }
  if (url.username || url.password) {
    throw new SafeFetchError('ADDRESS_NOT_ALLOWED', 'Addresses with a login are not allowed');
  }
  if (!ALLOWED_PORTS.has(url.port)) {
    throw new SafeFetchError('ADDRESS_NOT_ALLOWED', 'That port is not allowed');
  }
  url.hash = '';
  return url;
}

function bareHost(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, '');
}

async function resolvePublic(url: URL, deps: NetDeps): Promise<ResolvedAddress> {
  const host = bareHost(url);
  const literal = isIPLiteral(host);
  if (literal) {
    if (!isPublicIp(host)) {
      throw new SafeFetchError('ADDRESS_NOT_ALLOWED', 'That address is not allowed');
    }
    return { address: host, family: host.includes(':') ? 6 : 4 };
  }
  if (isForbiddenHostname(host)) {
    throw new SafeFetchError('ADDRESS_NOT_ALLOWED', 'That address is not allowed');
  }
  let addresses: ResolvedAddress[];
  try {
    addresses = await deps.lookup(host);
  } catch {
    throw new SafeFetchError('FETCH_FAILED', 'That website could not be found');
  }
  if (addresses.length === 0) {
    throw new SafeFetchError('FETCH_FAILED', 'That website could not be found');
  }
  // Every answer must be public: a mixed answer is how rebinding tricks start.
  if (addresses.some((a) => !isPublicIp(a.address))) {
    throw new SafeFetchError('ADDRESS_NOT_ALLOWED', 'That address is not allowed');
  }
  return addresses[0] as ResolvedAddress;
}

function isIPLiteral(host: string): boolean {
  return /^[0-9.]+$/.test(host) || host.includes(':');
}

function mediaTypeOf(contentType: string | undefined): string {
  return (contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
}

async function readCapped(
  res: RawResponse,
  maxBytes: number,
  signal: AbortSignal,
): Promise<Buffer> {
  const declared = Number(res.headers['content-length']);
  if (
    res.headers['content-encoding'] === undefined &&
    Number.isFinite(declared) &&
    declared > maxBytes
  ) {
    res.destroy();
    throw new SafeFetchError('TOO_LARGE', 'That page is too large');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of res.body) {
      if (signal.aborted) throw new SafeFetchError('TIMEOUT', 'That website took too long');
      size += chunk.length;
      if (size > maxBytes) {
        res.destroy();
        throw new SafeFetchError('TOO_LARGE', 'That page is too large');
      }
      chunks.push(Buffer.from(chunk));
    }
  } catch (err) {
    if (err instanceof SafeFetchError) throw err;
    if (signal.aborted) throw new SafeFetchError('TIMEOUT', 'That website took too long');
    throw new SafeFetchError('FETCH_FAILED', 'That website could not be read');
  }
  return Buffer.concat(chunks);
}

export function createSafeGet(deps: NetDeps): SafeGet {
  return async (rawUrl, opts) => {
    const maxRedirects = opts.maxRedirects ?? MAX_REDIRECTS;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? FETCH_TIMEOUT_MS);
    try {
      let url = vetUrl(rawUrl);
      for (let hop = 0; ; hop += 1) {
        const ip = await resolvePublic(url, deps);
        if (controller.signal.aborted)
          throw new SafeFetchError('TIMEOUT', 'That website took too long');
        let res: RawResponse;
        try {
          res = await deps.request({
            url,
            ip,
            signal: controller.signal,
            headers: {
              'user-agent': opts.userAgent,
              accept: opts.accept,
              'accept-encoding': 'gzip, br',
            },
          });
        } catch (err) {
          if (err instanceof SafeFetchError) throw err;
          if (controller.signal.aborted) {
            throw new SafeFetchError('TIMEOUT', 'That website took too long');
          }
          throw new SafeFetchError('FETCH_FAILED', 'That website could not be reached');
        }
        if (res.status >= 300 && res.status < 400 && res.headers.location) {
          res.destroy();
          if (hop >= maxRedirects) {
            throw new SafeFetchError('FETCH_FAILED', 'That address redirects too many times');
          }
          let next: string;
          try {
            next = new URL(res.headers.location, url).toString();
          } catch {
            throw new SafeFetchError('FETCH_FAILED', 'That address redirects somewhere invalid');
          }
          url = vetUrl(next);
          continue;
        }
        if (res.status === 401 || res.status === 403 || res.status === 429 || res.status === 451) {
          res.destroy();
          throw new SafeFetchError('SITE_BLOCKED', 'That website would not let us read the page');
        }
        if (res.status < 200 || res.status >= 300) {
          res.destroy();
          throw new SafeFetchError('FETCH_FAILED', `That website answered ${String(res.status)}`);
        }
        const mediaType = mediaTypeOf(res.headers['content-type']);
        if (!opts.allow(mediaType)) {
          res.destroy();
          throw new SafeFetchError(
            opts.wrongTypeReason ?? 'NOT_HTML',
            'That is not the kind of page we can read',
          );
        }
        const body = await readCapped(res, opts.maxBytes, controller.signal);
        return { url, mediaType, body };
      }
    } finally {
      clearTimeout(timer);
    }
  };
}

// ---------------------------------------------------------------- real network

async function systemLookup(host: string): Promise<ResolvedAddress[]> {
  const all = await dnsLookup(host, { all: true, verbatim: true });
  return all.map((a) => ({ address: a.address, family: a.family === 6 ? 6 : 4 }));
}

function decoded(res: http.IncomingMessage): AsyncIterable<Uint8Array> {
  switch (res.headers['content-encoding']) {
    case 'gzip':
      return res.pipe(createGunzip());
    case 'br':
      return res.pipe(createBrotliDecompress());
    case 'deflate':
      return res.pipe(createInflate());
    default:
      return res;
  }
}

function nodeRequest(req: Parameters<NetDeps['request']>[0]): Promise<RawResponse> {
  const { url, ip, headers, signal } = req;
  const lib = url.protocol === 'https:' ? https : http;
  return new Promise<RawResponse>((resolve, reject) => {
    const r = lib.request(
      {
        protocol: url.protocol,
        hostname: bareHost(url),
        port: url.port || undefined,
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        headers,
        signal,
        // Pin the connection to the address we vetted (node may ask for one or all).
        lookup: (_host: string, options: { all?: boolean }, cb: (...args: unknown[]) => void) => {
          if (options.all) cb(null, [{ address: ip.address, family: ip.family }]);
          else cb(null, ip.address, ip.family);
        },
      } as https.RequestOptions,
      (res) => {
        const hdrs: Record<string, string | undefined> = {};
        for (const [k, v] of Object.entries(res.headers)) {
          hdrs[k] = Array.isArray(v) ? v.join(', ') : v;
        }
        resolve({
          status: res.statusCode ?? 0,
          headers: hdrs,
          body: decoded(res),
          destroy: () => res.destroy(),
        });
      },
    );
    r.on('error', reject);
    r.end();
  });
}

export const systemNetDeps: NetDeps = { lookup: systemLookup, request: nodeRequest };
