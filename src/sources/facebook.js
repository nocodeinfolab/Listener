import { ApifyClient } from 'apify-client';
import { config, requireEnv } from '../config.js';

// Apify client is created once and reused across cycles.
let client = null;
function getClient() {
  if (!client) client = new ApifyClient({ token: requireEnv('APIFY_TOKEN') });
  return client;
}

const ACTOR = 'memo23/facebook-search-scraper';

// The actor can return posts, pages, people, places or events. We only want
// posts — the things that contain conversations. searchType: 'posts' below
// biases the actor toward posts, but this filter is a defensive backstop.
function isPost(item) {
  const t = (item.type || item.resultType || item.searchType || '').toLowerCase();
  if (t) return t.includes('post');
  return Boolean(item.text || item.postText || item.message);
}

function toItem(kw, post) {
  const id = post.id || post.postId || post.post_id || post.url;
  if (!id) return null;

  const text = post.text || post.postText || post.message || '';
  const title = text.split('\n')[0].slice(0, 120) || null;
  const url = post.url || post.postUrl || post.link || post.facebookUrl || null;
  if (!url) return null;

  // Timestamps arrive variously: seconds, milliseconds, ISO string, or null.
  let publishedAt = null;
  const raw = post.timestamp || post.time || post.createdAt || post.date;
  if (raw) {
    if (typeof raw === 'number') {
      publishedAt = new Date(raw < 1e12 ? raw * 1000 : raw);
    } else {
      const d = new Date(raw);
      if (!Number.isNaN(d.getTime())) publishedAt = d;
    }
  }

  return {
    source: 'facebook',
    externalId: String(id),
    keyword: kw.term,
    url,
    title,
    text,
    publishedAt,
    raw: post,
  };
}

export async function searchFacebook(kw, cfg = {}) {
  // Same query precedence as other channels: channel_queries → query → term.
  const query =
    (kw.channel_queries?.facebook && kw.channel_queries.facebook.trim()) ||
    (kw.query && kw.query.trim()) ||
    kw.term.trim();

  // Scan a little more than we'll keep, so the post filter still fills the limit.
  const limit = cfg.resultsPerQuery ?? config.search.resultsPerQuery ?? 10;
  const maxItems = Math.max(limit, 10);

  const run = await getClient().actor(ACTOR).call({
    searchQueries: [query],
    maxItems,
    searchType: 'posts',           // ← the fix: was defaulting to 'people'
    recentPosts: true,             // ← prefer recent content over popular
    proxy: { useApifyProxy: true },
    // onlyPostsNewerThan removed — the actor rejected it as unreadable
  });

  const { items } = await getClient().dataset(run.defaultDatasetId).listItems();

  return items
    .filter(isPost)
    .map((p) => toItem(kw, p))
    .filter(Boolean)
    .slice(0, limit);
}