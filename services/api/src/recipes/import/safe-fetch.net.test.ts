import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemNetDeps } from './safe-fetch';

/** The real Node adapter: the connection goes to the vetted address, not to DNS. */
describe('systemNetDeps.request', () => {
  let server: http.Server;
  let port = 0;
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (req.url === '/gz') {
        res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' });
        res.end(gzipSync('<p>zipped</p>'));
      } else {
        res.writeHead(200, {
          'content-type': 'text/html',
          'x-host': req.headers.host ?? '',
          'x-ua': req.headers['user-agent'] ?? '',
        });
        res.end('plain');
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => {
    server.close();
  });

  const get = async (path: string) => {
    const res = await systemNetDeps.request({
      url: new URL(`http://pinned.invalid:${String(port)}${path}`),
      ip: { address: '127.0.0.1', family: 4 },
      headers: { 'user-agent': 'TrolleyRecipeImporter/1.0 (+https://x.example)' },
      signal: new AbortController().signal,
    });
    const chunks: Buffer[] = [];
    for await (const c of res.body) chunks.push(Buffer.from(c));
    return { res, body: Buffer.concat(chunks).toString() };
  };

  it('connects to the pinned address, keeps the Host name and sends the headers', async () => {
    const { res, body } = await get('/plain');
    expect(body).toBe('plain');
    expect(res.headers['x-host']).toBe(`pinned.invalid:${String(port)}`);
    expect(res.headers['x-ua']).toContain('TrolleyRecipeImporter/1.0');
  });

  it('decodes gzip', async () => {
    expect((await get('/gz')).body).toBe('<p>zipped</p>');
  });
});
