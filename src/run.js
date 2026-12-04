import { query } from './db.js';
import { dispatchChannel } from './channels.js';
import { isRelevant } from './filter/index.js';
import { loadMonitors, linkMention } from './matching.js';
import { buildKw } from './queries.js';
import { sleep } from './util.js';

const MAX_AGE_DAYS = 30;
const log = (...args) => console.log(new Date().toISOString(), ...args);

function isFresh(item) {
  if (!item.publishedAt) return true;
  return item.publishedAt.getTime() >= Date.now() - MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
}

// Returns the mention id whether the row is new or already existed.
async function saveItem(item) {
  const status = isRelevant(item) ? 'new' : 'filtered';
  const r = await query(
    `INSERT INTO mentions
       (source, external_id, keyword, url, title, text, published_at, raw, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (source, external_id)
       DO UPDATE SET found_at = mentions.found_at
     RETURNING id, status, (xmax = 0) AS inserted`,
    [
      item.source, item.externalId, item.keyword, item.url, item.title,
      item.text, item.publishedAt, JSON.stringify(item.raw ?? null), status,
    ]
  );
  return r.rows[0];
}

// Distinct (topic, geography) pairs that at least one active monitor wants on this channel.
function unitsFor(channel, monitors) {
  const units = new Map();
  for (const m of monitors) {
    if (!m.sources.includes(channel)) continue;
    for (const topic of m.topic) {
      units.set(`${topic}|${m.geography}`, { topic, geography: m.geography });
    }
  }
  return [...units.values()];
}

export async function runCycle() {
  const monitors = await loadMonitors();
  if (!monitors.length) {
    log('No active monitors with topics.');
    return;
  }

  const { rows: channels } = await query(
    `SELECT name, config FROM channels WHERE enabled ORDER BY name`
  );

  let searches = 0, failed = 0, fetched = 0, saved = 0, linked = 0, stale = 0;

  for (const ch of channels) {
    if (ch.name === 'nairaland') continue; // runs on its own loop
    for (const unit of unitsFor(ch.name, monitors)) {
      searches++;
      try {
        const kw = buildKw(unit.topic, unit.geography);
        const raw = await dispatchChannel(kw, ch.name, ch.config || {});
        const items = raw.filter((it) => (isFresh(it) ? true : (stale++, false)));
        fetched += items.length;

        for (const item of items) {
          const row = await saveItem(item);
          if (row.inserted) saved++;
          if (row.status === 'filtered') continue;
          linked += await linkMention(monitors, {
            source: item.source,
            topic: unit.topic,
            geography: unit.geography,
            mentionId: row.id,
            haystack: `${item.title || ''} ${item.text || ''}`,
          });
        }
      } catch (e) {
        failed++;
        log('search failed:', unit.topic, ch.name, e.message);
      }
      const minDelay = ch.config?.requestDelayMsMin ?? 300;
      const maxDelay = ch.config?.requestDelayMsMax ?? minDelay;
      await sleep(minDelay + Math.random() * Math.max(0, maxDelay - minDelay));
    }
  }

  log(`cycle done: ${searches} searches (${failed} failed), ${fetched} results, ` +
      `${saved} new mentions, ${linked} account links, ${stale} stale`);
}