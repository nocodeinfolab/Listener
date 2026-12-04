import { config, requireEnv } from '../config.js';

// Uses @the-convocation/twitter-scraper, a reverse-engineered client for
// X's frontend API. This is against X's Automation Rules. Use a burner or
// accept the risk to your account. Cookies (not login) are used deliberately:
// programmatic login is the single most-flagged operation, and skipping it
// removes the biggest risk from an account that runs intermittently.
//
// .env:
//   X_AUTH_TOKEN=<auth_token cookie value from x.com>
//   X_CT0=<ct0 cookie value from x.com>

let scraperPromise = null;

async function getScraper() {
  if (!scraperPromise) {
    scraperPromise = (async () => {
      const { Scraper } = await import('@the-convocation/twitter-scraper');
      const authToken = requireEnv('X_AUTH_TOKEN');
      const ct0 = requireEnv('X_CT0');
      const scraper = new Scraper();
      await scraper.setCookies([`auth_token=${authToken}`, `ct0=${ct0}`]);
      const loggedIn = await scraper.isLoggedIn();
      if (!loggedIn) {
        scraperPromise = null; // don't cache a dead scraper
        throw new Error(
          'X cookies are not valid. Re-export auth_token and ct0 from x.com devtools.'
        );
      }
      return scraper;
    })().catch((e) => {
      scraperPromise = null;
      throw e;
    });
  }
  return scraperPromise;
}

// Library returns tweet-shaped objects; normalise to our item shape.
function toItem(kw, tweet) {
  const id = tweet.id || tweet.tweetId || tweet.rest_id;
  if (!id) return null;
  const username = tweet.username || tweet.author?.username || 'i';
  const url = `https://x.com/${username}/status/${id}`;
  const text = tweet.text || tweet.rawContent || '';
  const title = text.split('\n')[0].slice(0, 120) || null;
  const ts = tweet.timeParsed || tweet.createdAt || null;
  return {
    source: 'x',
    externalId: id, // dedupe on tweet ID, not URL (URL can vary with username changes)
    keyword: kw.term,
    url,
    title,
    text,
    publishedAt: ts instanceof Date ? ts : ts ? new Date(ts) : null,
    raw: tweet,
  };
}

export async function searchX(kw, cfg = {}) {
  const limit = cfg.resultsPerQuery ?? config.search.resultsPerQuery ?? 10;
  const scraper = await getScraper();

  // Prefer a channel-specific query, then a global custom query, then the bare term.
  const q =
    (kw.channel_queries?.x && kw.channel_queries.x.trim()) ||
    (kw.query && kw.query.trim()) ||
    kw.term.trim();

  // X's search returns whatever matches, including very old tweets. Drop
  // anything older than maxAgeDays — a 2-year-old tweet isn't a conversation
  // you can join.
  const maxAgeDays = cfg.maxAgeDays ?? 14;
  const cutoff = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;

  const items = [];
  for await (const tweet of scraper.searchTweets(q, limit, 'Latest')) {
    const item = toItem(kw, tweet);
    if (!item) continue;
    if (item.publishedAt && item.publishedAt.getTime() < cutoff) continue;
    items.push(item);
    if (items.length >= limit) break;

  }
  if (items.length === 0) {
    console.warn(new Date().toISOString(), 'x: 0 results for', JSON.stringify(q), 'limit=' + limit);
  } else {
    console.log(new Date().toISOString(), 'x:', items.length, 'results for', JSON.stringify(q));
  }
  return items;
}