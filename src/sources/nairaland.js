import 'dotenv/config';
import { query } from '../db.js';
import { sleep } from '../util.js';
import { loadMonitors, linkMention } from '../matching.js';
const BASE = 'https://www.nairaland.com';
const TOPICS_URL = `${BASE}/topics`;

const EVERY_MINUTES = Math.max(5, parseInt(process.env.NAIRALAND_EVERY_MINUTES || '30', 10));
const DELAY_SECONDS = Math.max(1, parseInt(process.env.NAIRALAND_DELAY_SECONDS || '5', 10));
const USER_AGENT = process.env.NAIRALAND_USER_AGENT || 'listener-probe/0.1';
const BOARDS = (process.env.NAIRALAND_BOARDS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const BLOCK_PAUSE_MS = 60 * 60 * 1000;

// Thread links: /8760381/october-breast-cancer-awareness-month
// Page 2+ adds /2 — same thread, so the trailing /digits is optional.
const THREAD_RE = /<a[^>]+href="\/(\d+)\/([^"?#]+)(?:\/\d+)?"[^>]*>([\s\S]*?)<\/a>/g;

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Whole word or phrase, last word optionally plural. "Cancer" matches
// "Cancer"/"Cancers" but not "Cancerous". "Cancer Care" matches the phrase.
export function matchesTitle(title, term) {
  const words = term.trim().toLowerCase().split(/\s+/);
  const pattern = words
    .map((w, i) => (i === words.length - 1 ? `${escapeRegex(w)}s?` : escapeRegex(w)))
    .join('\\s+');
  return new RegExp(`\\b${pattern}\\b`, 'i').test(title);
}

function decodeEntities(s) {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

function stripTags(s) {
  return s.replace(/<[^>]*>/g, ' ');
}

export function parseThreads(html) {
  const threads = [];
  const seen = new Set();
  let m;
  THREAD_RE.lastIndex = 0;
  while ((m = THREAD_RE.exec(html))) {
    const [, id, slug, rawTitle] = m;
    if (seen.has(id)) continue;
    seen.add(id);
    const title = decodeEntities(stripTags(rawTitle)).replace(/\s+/g, ' ').trim();
    if (!title) continue;
    threads.push({ id, slug, title, url: `${BASE}/${id}/${slug}` });
  }
  return threads;
}

async function fetchHtml(url) {
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'text/html' } });
  if (res.status === 403 || res.status === 429 || res.status === 503) {
    const err = new Error(`Nairaland blocked: HTTP ${res.status}`);
    err.blocked = true;
    throw err;
  }
  if (!res.ok) throw new Error(`Nairaland HTTP ${res.status}`);
  return res.text();
}

async function getLastId() {
  const { rows } = await query(
    `SELECT last_external_id FROM source_state WHERE source = 'nairaland'`
  );
  return rows[0]?.last_external_id ? Number(rows[0].last_external_id) : 0;
}

async function setLastId(id) {
  await query(
    `INSERT INTO source_state (source, last_external_id, updated_at)
     VALUES ('nairaland', $1, now())
     ON CONFLICT (source) DO UPDATE
       SET last_external_id = EXCLUDED.last_external_id,
           updated_at = now()`,
    [String(id)]
  );
}

async function fetchAllThreads() {
  const urls = [TOPICS_URL, ...BOARDS.map((b) => `${BASE}/${b}`)];
  const all = [];
  for (let i = 0; i < urls.length; i++) {
    if (i > 0) await sleep(DELAY_SECONDS * 1000);
    const html = await fetchHtml(urls[i]);
    all.push(...parseThreads(html));
  }
  return all;
}

export async function runOnce({ dryRun = false, baseline = false } = {}) {
  const lastId = await getLastId();
  const threads = await fetchAllThreads();
  const newestId = threads.reduce((max, t) => Math.max(max, Number(t.id)), lastId);

  if (baseline) {
    if (!dryRun && newestId > lastId) await setLastId(newestId);
    return { fetched: threads.length, fresh: 0, matched: 0, saved: 0, newestId, baselined: true };
  }

  const fresh = threads.filter((t) => Number(t.id) > lastId);
  if (!fresh.length) {
    return { fetched: threads.length, fresh: 0, matched: 0, saved: 0, newestId };
  }

  const monitors = (await loadMonitors()).filter((m) => m.sources.includes('nairaland'));
  const topics = [...new Set(monitors.flatMap((m) => m.topic))];
  let matched = 0;
  let saved = 0;

  for (const thread of fresh) {
    for (const topic of topics) {
      if (!matchesTitle(thread.title, topic)) continue;
      matched++;
      if (dryRun) continue;
      const r = await query(
        `INSERT INTO mentions
           (source, external_id, keyword, url, title, text, status)
         VALUES ('nairaland', $1, $2, $3, $4, NULL, 'new')
         ON CONFLICT (source, external_id)
           DO UPDATE SET found_at = mentions.found_at
         RETURNING id, (xmax = 0) AS inserted`,
        [thread.id, topic, thread.url, thread.title]
      );
      if (r.rows[0].inserted) saved++;
      await linkMention(monitors, {
        source: 'nairaland',
        topic,
        geography: null,
        mentionId: r.rows[0].id,
        haystack: thread.title,
      });
    }
  }
  if (!dryRun && newestId > lastId) await setLastId(newestId);
  return { fetched: threads.length, fresh: fresh.length, matched, saved, newestId };
}

export async function runLoop() {
  console.log(
    `Nairaland direct source. Every ${EVERY_MINUTES} min, ${DELAY_SECONDS}s between requests.` +
      (BOARDS.length ? ` Boards: ${BOARDS.join(', ')}` : '')
  );

  for (;;) {
    try {
      const r = await runOnce();
      console.log(
        new Date().toISOString(),
        `nairaland: fetched ${r.fetched}, fresh ${r.fresh}, matched ${r.matched}, saved ${r.saved}`
      );
    } catch (e) {
      if (e.blocked) {
        console.error(new Date().toISOString(), 'nairaland blocked:', e.message);
        
        await sleep(BLOCK_PAUSE_MS);
        continue;
      }
      console.error(new Date().toISOString(), 'nairaland error:', e.message);
    }
    await sleep(EVERY_MINUTES * 60 * 1000);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (process.argv.includes('--baseline')) {
    runOnce({ baseline: true })
      .then((r) => {
        console.log('baselined at thread id', r.newestId);
        process.exit(0);
      })
      .catch((e) => {
        console.error('baseline failed:', e.message);
        process.exit(1);
      });
  } else {
    runLoop().catch((e) => {
      console.error('nairaland loop crashed:', e);
      process.exit(1);
    });
  }
}