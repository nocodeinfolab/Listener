import 'dotenv/config';
import { searchTikTok } from './sources/tiktok.js';
import { query, close } from './db.js';

try {
  const { rows: keywords } = await query(
    `SELECT term, query, channel_queries FROM keywords WHERE active ORDER BY id LIMIT 1`
  );
  if (!keywords.length) {
    console.error('No active keywords in the database.');
    process.exit(1);
  }

  const kw = keywords[0];
  console.log(`Testing first active keyword: "${kw.term}"`);

  const items = await searchTikTok(kw, { resultsPerQuery: 5 });
  console.log('items:', items.length);

  if (items[0]) {
    console.log(JSON.stringify(items[0], null, 2));
  } else {
    console.log('(zero items — check stderr from the scraper, or the hashtag may be too narrow)');
  }
} catch (e) {
  console.error('FAILED:', e.message);
} finally {
  await close().catch(() => {});
}