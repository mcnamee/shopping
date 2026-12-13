/**
 * Special Buys step (D-134): one polite GET of ALDI's /special-buys page, then PutItem of each
 * campaign under SPECIALBUYS#current. Runs daily and after the Friday full scrape (GitHub runner).
 *
 *   npm run special-buys -w @trolley/scraper -- --dry-run [--out campaigns.json]
 *   TABLE_NAME=... npm run special-buys -w @trolley/scraper
 */
import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { fetchSpecialBuys, writeSpecialBuys } from './special-buys';

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: { 'dry-run': { type: 'boolean', default: false }, out: { type: 'string' } },
  });
  const tableName = process.env.TABLE_NAME;
  if (!values['dry-run'] && !tableName) {
    throw new Error('TABLE_NAME is required unless --dry-run is given');
  }
  const log = (e: Record<string, unknown>) => console.error(JSON.stringify(e));
  const campaigns = await fetchSpecialBuys({ log });
  if (values.out) writeFileSync(values.out, `${JSON.stringify(campaigns, null, 2)}\n`);
  if (!values['dry-run'] && tableName) {
    const doc = DynamoDBDocumentClient.from(new DynamoDBClient({}));
    await writeSpecialBuys(doc, tableName, campaigns, new Date().toISOString());
  }
  console.log(
    JSON.stringify(
      { campaigns: campaigns.length, dryRun: values['dry-run'], items: campaigns },
      null,
      2,
    ),
  );
  return 0;
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(String(err));
    process.exit(1);
  },
);
