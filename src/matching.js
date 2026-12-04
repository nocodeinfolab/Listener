import { query } from './db.js';

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Whole word or phrase, optional plural on the last word.
export function containsTerm(haystack, term) {
  const pattern = term.split(' ').map(escapeRegex).join('\\s+');
  return new RegExp(`\\b${pattern}s?\\b`, 'i').test(haystack);
}

// Active monitors with their terms grouped by kind.
export async function loadMonitors() {
  const { rows } = await query(
    `SELECT m.id, m.account_id, m.geography, m.sources, t.kind, t.normalized
     FROM monitors m
     JOIN monitor_terms t ON t.monitor_id = m.id
     WHERE m.active
     ORDER BY m.id`
  );
  const byId = new Map();
  for (const r of rows) {
    if (!byId.has(r.id)) {
      byId.set(r.id, {
        id: r.id,
        accountId: r.account_id,
        geography: r.geography,
        sources: r.sources,
        topic: [],
        context: [],
        exclude: [],
      });
    }
    byId.get(r.id)[r.kind].push(r.normalized);
  }
  return [...byId.values()].filter((m) => m.topic.length);
}

// Link one saved mention to every monitor that should see it.
export async function linkMention(monitors, { source, topic, geography, mentionId, haystack }) {
  let linked = 0;
  for (const m of monitors) {
    if (!m.sources.includes(source)) continue;
    if (!m.topic.includes(topic)) continue;
    if (geography && m.geography !== geography) continue;
    if (m.exclude.some((t) => containsTerm(haystack, t))) continue;
    if (m.context.length && !m.context.some((t) => containsTerm(haystack, t))) continue;

    const r = await query(
      `INSERT INTO account_mentions (account_id, monitor_id, mention_id, matched_term)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (account_id, mention_id) DO NOTHING`,
      [m.accountId, m.id, mentionId, topic]
    );
    linked += r.rowCount;
  }
  return linked;
}