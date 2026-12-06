import { describe, expect, it } from 'vitest';
import { isForbiddenHostname, isPublicIp } from './ip';
import {
  createSafeGet,
  SafeFetchError,
  vetUrl,
  type NetDeps,
  type RawResponse,
  type SafeGetOptions,
} from './safe-fetch';

describe('isPublicIp', () => {
  it.each([
    '10.0.0.1',
    '10.255.255.255',
    '127.0.0.1',
    '127.1.2.3',
    '169.254.169.254',
    '169.254.0.1',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '255.255.255.255',
    '192.0.2.5',
    '198.18.0.1',
    '::',
    '::1',
    'fe80::1',
    'fc00::1',
    'fd12:3456::1',
    'ff02::1',
    '2001:db8::1',
    '64:ff9b::7f00:1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:a9fe:a9fe',
    '0:0:0:0:0:ffff:10.0.0.1',
    'not an ip',
    '',
  ])('refuses %s', (ip) => {
    expect(isPublicIp(ip)).toBe(false);
  });

  it.each([
    '8.8.8.8',
    '1.1.1.1',
    '172.15.0.1',
    '172.32.0.1',
    '203.0.114.1',
    '2606:4700:4700::1111',
    '::ffff:8.8.8.8',
  ])('allows %s', (ip) => {
    expect(isPublicIp(ip)).toBe(true);
  });

  it('refuses names that point at the machine or its network', () => {
    for (const h of [
      'localhost',
      'a.localhost',
      'printer.local',
      'db.internal',
      'metadata.google.internal',
      'intranet',
    ]) {
      expect(isForbiddenHostname(h)).toBe(true);
    }
    expect(isForbiddenHostname('www.recipetineats.com')).toBe(false);
  });
});

describe('vetUrl', () => {
  it('accepts http(s) on default ports and drops the fragment', () => {
    expect(vetUrl('https://ex.com/r?x=1#top').toString()).toBe('https://ex.com/r?x=1');
    expect(vetUrl('http://ex.com:80/r').hostname).toBe('ex.com');
    expect(vetUrl('https://ex.com:443/').hostname).toBe('ex.com');
  });

  it.each([
    'ftp://ex.com/',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'gopher://ex.com/',
    'https://user:pw@ex.com/',
    'https://ex.com:8443/',
    'http://ex.com:22/',
    'not a url',
    '',
  ])('rejects %s', (u) => {
    expect(() => vetUrl(u)).toThrow(SafeFetchError);
  });
});

// ---------------------------------------------------------------- fake network

interface FakeReply {
  status?: number;
  headers?: Record<string, string>;
  body?: string | Buffer | (() => AsyncIterable<Uint8Array>);
  hang?: boolean;
}

function fakeNet(
  dns: Record<string, string[]>,
  replies: Record<string, FakeReply | FakeReply[]>,
): NetDeps & {
  requests: Array<{ url: string; ip: string; headers: Record<string, string> }>;
  lookups: string[];
} {
  const requests: Array<{ url: string; ip: string; headers: Record<string, string> }> = [];
  const lookups: string[] = [];
  const counters = new Map<string, number>();
  return {
    requests,
    lookups,
    lookup: async (host) => {
      lookups.push(host);
      const a = dns[host];
      if (!a) throw new Error('ENOTFOUND');
      return a.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
    },
    request: async ({ url, ip, headers, signal }) => {
      requests.push({ url: url.toString(), ip: ip.address, headers });
      const r = replies[url.toString()];
      if (!r) throw new Error('ECONNREFUSED');
      const n = counters.get(url.toString()) ?? 0;
      counters.set(url.toString(), n + 1);
      const reply = Array.isArray(r) ? (r[Math.min(n, r.length - 1)] as FakeReply) : r;
      if (reply.hang) {
        await new Promise<never>((_, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')));
        });
      }
      const body = reply.body ?? '';
      const res: RawResponse = {
        status: reply.status ?? 200,
        headers: { 'content-type': 'text/html; charset=utf-8', ...reply.headers },
        body:
          typeof body === 'function'
            ? body()
            : (async function* () {
                yield Buffer.from(body);
              })(),
        destroy: () => undefined,
      };
      return res;
    },
  };
}

const HTML: SafeGetOptions = {
  userAgent: 'TrolleyRecipeImporter/1.0 (+https://trolley.example.com)',
  accept: 'text/html',
  allow: (t) => t === 'text/html',
  maxBytes: 1000,
  timeoutMs: 200,
};
const reason = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'none';
  } catch (err) {
    return err instanceof SafeFetchError ? err.reason : `other:${String(err)}`;
  }
};

describe('createSafeGet', () => {
  const PUB = { 'ex.com': ['93.184.216.34'], 'cdn.ex.com': ['93.184.216.35'] };

  it('fetches, pins to the resolved address and sends the honest User-Agent', async () => {
    const net = fakeNet(PUB, { 'https://ex.com/r': { body: '<html>hi</html>' } });
    const res = await createSafeGet(net)('https://ex.com/r#frag', HTML);
    expect(res.body.toString()).toBe('<html>hi</html>');
    expect(res.mediaType).toBe('text/html');
    expect(res.url.toString()).toBe('https://ex.com/r');
    expect(net.requests[0]).toMatchObject({ ip: '93.184.216.34' });
    expect(net.requests[0]?.headers['user-agent']).toBe(
      'TrolleyRecipeImporter/1.0 (+https://trolley.example.com)',
    );
  });

  it('refuses private, loopback, link-local and metadata hosts without any request', async () => {
    const net = fakeNet(
      {
        'evil.ex.com': ['10.0.0.5'],
        'mixed.ex.com': ['93.184.216.34', '127.0.0.1'],
        'v6.ex.com': ['::1'],
      },
      {},
    );
    const get = createSafeGet(net);
    for (const u of [
      'http://127.0.0.1/',
      'http://localhost/',
      'http://[::1]/',
      'http://169.254.169.254/latest/meta-data/',
      'http://0x7f.1/',
      'http://2130706433/',
      'http://10.0.0.1/',
      'http://[::ffff:127.0.0.1]/',
      'http://evil.ex.com/',
      'http://mixed.ex.com/',
      'http://v6.ex.com/',
      'http://service.internal/',
      'ftp://ex.com/',
      'https://ex.com:8443/',
    ]) {
      expect(await reason(get(u, HTML)), u).toBe('ADDRESS_NOT_ALLOWED');
    }
    expect(net.requests).toHaveLength(0);
  });

  it('reports an unknown host as unreachable', async () => {
    expect(await reason(createSafeGet(fakeNet({}, {}))('https://nowhere.test/', HTML))).toBe(
      'FETCH_FAILED',
    );
  });

  it('follows redirects and re-checks every hop', async () => {
    const net = fakeNet(
      { ...PUB, 'trap.ex.com': ['192.168.1.10'] },
      {
        'https://ex.com/a': { status: 301, headers: { location: '/b' } },
        'https://ex.com/b': { status: 302, headers: { location: 'https://cdn.ex.com/c#x' } },
        'https://cdn.ex.com/c': { body: 'done' },
        'https://ex.com/to-private': {
          status: 302,
          headers: { location: 'http://trap.ex.com/secret' },
        },
        'https://ex.com/to-literal': {
          status: 307,
          headers: { location: 'http://169.254.169.254/latest' },
        },
        'https://ex.com/to-scheme': { status: 302, headers: { location: 'file:///etc/passwd' } },
      },
    );
    const get = createSafeGet(net);
    const ok = await get('https://ex.com/a', HTML);
    expect(ok.url.toString()).toBe('https://cdn.ex.com/c');
    expect(ok.body.toString()).toBe('done');
    expect(await reason(get('https://ex.com/to-private', HTML))).toBe('ADDRESS_NOT_ALLOWED');
    expect(await reason(get('https://ex.com/to-literal', HTML))).toBe('ADDRESS_NOT_ALLOWED');
    expect(await reason(get('https://ex.com/to-scheme', HTML))).toBe('ADDRESS_NOT_ALLOWED');
    expect(net.requests.map((r) => r.ip)).not.toContain('192.168.1.10');
  });

  it('allows at most 3 redirects', async () => {
    const chain: Record<string, FakeReply> = {};
    for (let i = 0; i < 6; i += 1) {
      chain[`https://ex.com/${String(i)}`] = {
        status: 302,
        headers: { location: `/${String(i + 1)}` },
      };
    }
    chain['https://ex.com/3'] = { body: 'three hops' };
    const get = createSafeGet(fakeNet(PUB, chain));
    expect((await get('https://ex.com/0', HTML)).body.toString()).toBe('three hops');
    expect(await reason(get('https://ex.com/1', { ...HTML }))).toBe('none');
    chain['https://ex.com/3'] = { status: 302, headers: { location: '/4' } };
    expect(await reason(createSafeGet(fakeNet(PUB, chain))('https://ex.com/0', HTML))).toBe(
      'FETCH_FAILED',
    );
  });

  it('caps the body, declared or streamed', async () => {
    const get = createSafeGet(
      fakeNet(PUB, {
        'https://ex.com/declared': { headers: { 'content-length': '5000' }, body: 'x' },
        'https://ex.com/streamed': { body: 'y'.repeat(1500) },
        'https://ex.com/exact': { body: 'z'.repeat(1000) },
        'https://ex.com/endless': {
          body: async function* () {
            for (;;) yield Buffer.alloc(400);
          },
        },
      }),
    );
    expect(await reason(get('https://ex.com/declared', HTML))).toBe('TOO_LARGE');
    expect(await reason(get('https://ex.com/streamed', HTML))).toBe('TOO_LARGE');
    expect(await reason(get('https://ex.com/endless', HTML))).toBe('TOO_LARGE');
    expect((await get('https://ex.com/exact', HTML)).body).toHaveLength(1000);
  });

  it('accepts only the allowed content types', async () => {
    const get = createSafeGet(
      fakeNet(PUB, {
        'https://ex.com/pdf': { headers: { 'content-type': 'application/pdf' }, body: '%PDF' },
        'https://ex.com/json': { headers: { 'content-type': 'application/json' }, body: '{}' },
        'https://ex.com/none': { headers: { 'content-type': '' }, body: 'x' },
        'https://ex.com/ok': { headers: { 'content-type': 'TEXT/HTML;charset=UTF-8' }, body: 'ok' },
      }),
    );
    expect(await reason(get('https://ex.com/pdf', HTML))).toBe('NOT_HTML');
    expect(await reason(get('https://ex.com/json', HTML))).toBe('NOT_HTML');
    expect(await reason(get('https://ex.com/none', HTML))).toBe('NOT_HTML');
    expect((await get('https://ex.com/ok', HTML)).body.toString()).toBe('ok');
  });

  it('maps site refusals, errors and timeouts', async () => {
    const get = createSafeGet(
      fakeNet(PUB, {
        'https://ex.com/403': { status: 403 },
        'https://ex.com/429': { status: 429 },
        'https://ex.com/404': { status: 404 },
        'https://ex.com/500': { status: 500 },
        'https://ex.com/slow': { hang: true },
      }),
    );
    expect(await reason(get('https://ex.com/403', HTML))).toBe('SITE_BLOCKED');
    expect(await reason(get('https://ex.com/429', HTML))).toBe('SITE_BLOCKED');
    expect(await reason(get('https://ex.com/404', HTML))).toBe('FETCH_FAILED');
    expect(await reason(get('https://ex.com/500', HTML))).toBe('FETCH_FAILED');
    expect(await reason(get('https://ex.com/slow', { ...HTML, timeoutMs: 30 }))).toBe('TIMEOUT');
  });

  it('applies one deadline across the whole redirect chain', async () => {
    const get = createSafeGet(
      fakeNet(PUB, {
        'https://ex.com/a': { status: 302, headers: { location: '/b' } },
        'https://ex.com/b': { hang: true },
      }),
    );
    expect(await reason(get('https://ex.com/a', { ...HTML, timeoutMs: 40 }))).toBe('TIMEOUT');
  });
});
