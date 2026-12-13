import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { PutCommand } from '@aws-sdk/lib-dynamodb';
import { describe, expect, it, vi } from 'vitest';
import { AldiBlockedError } from '../src/aldi-client';
import { fetchSpecialBuys, parseSpecialBuys, writeSpecialBuys } from '../src/special-buys';

// Trimmed from the real https://www.aldi.com.au/special-buys page (13 Dec 2026).
const html = readFileSync(path.join(__dirname, 'fixtures/special-buys-page.html'), 'utf8');

describe('parseSpecialBuys', () => {
  it('returns only the dated campaign teasers, with ALDI title, image and link', () => {
    const c = parseSpecialBuys(html);
    expect(c.map((x) => x.onSaleDate)).toEqual(['2026-12-12', '2026-12-16', '2026-12-23']);
    expect(c[0]).toEqual({
      onSaleDate: '2026-12-12',
      title: 'Saturday 12th December',
      imageUrl:
        'https://dm.apac.cms.aldi.cx/is/image/aldiprodapac/26_50_Sat-774028-759781-768705-en-FR01_BlockModule_1440x720?wid=720',
      url: 'https://www.aldi.com.au/special-buys/2026-12-12',
    });
  });

  it('ignores non-campaign teasers (catalogue, returns policy, delays)', () => {
    expect(JSON.stringify(parseSpecialBuys(html))).not.toMatch(/catalogue|returns|delays/i);
  });

  it('accepts relative links, decodes entities, drops duplicate dates and bad images', () => {
    const teaser = (href: string, img: string, title: string) =>
      `<div class="cms-multilayout-teaser"><img src="${img}"><p class="cms-multilayout-teaser__title">${title}</p><a href="${href}">Explore</a></div>`;
    const page = [
      teaser(
        '/special-buys/2026-12-23',
        'https://dm.apac.cms.aldi.cx/is/image/a?wid=1',
        'Wed &amp; <b>23rd</b>',
      ),
      teaser('/special-buys/2026-12-23', 'https://dm.apac.cms.aldi.cx/is/image/b?wid=1', 'Dup'),
      teaser('/special-buys/2026-12-26', 'https://evil.example.com/x.jpg', 'Bad image host'),
    ].join('');
    expect(parseSpecialBuys(page)).toEqual([
      {
        onSaleDate: '2026-12-23',
        title: 'Wed & 23rd',
        imageUrl: 'https://dm.apac.cms.aldi.cx/is/image/a?wid=720',
        url: 'https://www.aldi.com.au/special-buys/2026-12-23',
      },
    ]);
  });

  it('returns nothing for an unrelated page', () => {
    expect(parseSpecialBuys('<html><body>Hello</body></html>')).toEqual([]);
  });
});

const page = (body: string, status = 200) => new Response(body, { status });

describe('fetchSpecialBuys', () => {
  it('sends the honest User-Agent and parses the page', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(page(html));
    const c = await fetchSpecialBuys({ fetchImpl });
    expect(c).toHaveLength(3);
    const init = fetchImpl.mock.calls[0]![1] as RequestInit;
    expect((init.headers as Record<string, string>)['user-agent']).toMatch(/^TrolleyCatalogue/);
  });

  it('stops at a 403 block without retrying', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(page('Access Denied', 403));
    await expect(fetchSpecialBuys({ fetchImpl })).rejects.toBeInstanceOf(AldiBlockedError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('retries a 503 with backoff then succeeds', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(page('x', 503))
      .mockResolvedValueOnce(page(html));
    const sleep = vi.fn().mockResolvedValue(undefined);
    await expect(fetchSpecialBuys({ fetchImpl, sleep })).resolves.toHaveLength(3);
    expect(sleep).toHaveBeenCalledWith(2000);
  });

  it('fails when the page has no campaigns', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(page('<html></html>'));
    await expect(fetchSpecialBuys({ fetchImpl })).rejects.toThrow(/No Special Buys/);
  });
});

describe('writeSpecialBuys', () => {
  it('puts one SPECIALBUYS#current item per campaign with a TTL, nothing else', async () => {
    const sent: PutCommand[] = [];
    await writeSpecialBuys(
      { send: async (c) => void sent.push(c) },
      'T',
      parseSpecialBuys(html),
      '2026-12-13T00:00:00.000Z',
    );
    expect(sent).toHaveLength(3);
    const item = sent[0]!.input.Item!;
    expect(sent[0]!.input.TableName).toBe('T');
    expect(item).toMatchObject({
      pk: 'SPECIALBUYS#current',
      sk: '2026-12-12',
      title: 'Saturday 12th December',
      fetchedAt: '2026-12-13T00:00:00.000Z',
      ttl: Date.parse('2026-12-26T00:00:00Z') / 1000,
    });
    for (const c of sent) expect(String(c.input.Item!.pk)).toMatch(/^SPECIALBUYS#/);
  });
});
