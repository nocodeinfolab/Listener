import { query } from '../db.js';
import { SEED_LABELS } from '../signals/labels.js';

const SOURCES = ['x', 'facebook', 'tiktok', 'nairaland', 'web'];
const STATUSES = ['new', 'reviewed', 'dismissed'];
const PRIORITIES = ['high', 'medium', 'low'];
const AUTHORS = ['individual', 'organisation', 'media', 'unknown'];
const INTENT_RE = /^[a-z]+( [a-z]+){0,3}$/;

const ORDER_RECENT = `COALESCE(m.published_at, m.found_at) DESC, am.id DESC`;
const ORDER_PRIORITY =
  `CASE s.priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 WHEN 'low' THEN 2 ELSE 3 END, ${ORDER_RECENT}`;

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

async function intentGroups(accountId) {
  const { rows } = await query(
    `SELECT intent, count(*)::int AS n FROM signals
     WHERE account_id = $1 GROUP BY intent ORDER BY n DESC, intent`,
    [accountId]
  );
  const shown = rows.filter((r) => SEED_LABELS.includes(r.intent) || r.n >= 5);
  const other = rows.filter((r) => !shown.includes(r)).reduce((t, r) => t + r.n, 0);
  return { shown, other };
}

function filtersFrom(input) {
  const source = SOURCES.includes(input.source) ? input.source : null;
  const status = STATUSES.includes(input.status) ? input.status : null;
  const priority = PRIORITIES.includes(input.priority) ? input.priority : null;
  const author = AUTHORS.includes(input.author) ? input.author : null;
  const q = String(input.q || '').trim().slice(0, 100);
  const like = q ? `%${q.replace(/[\\%_]/g, '\\$&')}%` : null;
  return { source, status, priority, author, like };
}

function buildWhere(accountId, f, intent, otherIntents) {
  const where = `
    am.account_id = $1
    AND ($2::text IS NULL OR m.source = $2)
    AND (($3::text IS NOT NULL AND am.status = $3)
         OR ($3::text IS NULL AND am.status <> 'dismissed'))
    AND ($4::text IS NULL OR m.title ILIKE $4 OR m.text ILIKE $4)
    AND ($5::text IS NULL OR s.intent = $5)
    AND ($6::text[] IS NULL OR s.intent <> ALL($6::text[]))
    AND ($7::text IS NULL OR s.author_type = $7)
    AND ($8::text IS NULL OR s.priority = $8)`;
  const params = [accountId, f.source, f.status, f.like, intent, otherIntents, f.author, f.priority];
  return { where, params };
}

async function resolveIntent(input, accountId) {
  const rawIntent = String(input.intent || '').trim().toLowerCase();
  if (rawIntent === 'other') {
    const { shown } = await intentGroups(accountId);
    return { intent: null, otherIntents: shown.map((r) => r.intent) };
  }
  if (rawIntent.length <= 30 && INTENT_RE.test(rawIntent)) {
    return { intent: rawIntent, otherIntents: null };
  }
  return { intent: null, otherIntents: null };
}

export function registerConversationRoutes(app, requireAuth) {
  app.get(
    '/api/conversations',
    requireAuth,
    wrap(async (req, res) => {
      const f = filtersFrom(req.query);
      const { intent, otherIntents } = await resolveIntent(req.query, req.user.accountId);
      const { where, params } = buildWhere(req.user.accountId, f, intent, otherIntents);

      const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 50);
      const offset = Math.min(Math.max(parseInt(req.query.offset, 10) || 0, 0), 5000);
      const order = req.query.sort === 'priority' ? ORDER_PRIORITY : ORDER_RECENT;

      const from = `
        FROM account_mentions am
        JOIN mentions m ON m.id = am.mention_id
        JOIN monitors mo ON mo.id = am.monitor_id
        LEFT JOIN signals s ON s.account_mention_id = am.id`;

      const { rows } = await query(
        `SELECT am.id, am.status, am.matched_term, mo.name AS monitor_name,
                m.source, m.url, m.title, left(m.text, 300) AS snippet,
                m.author, m.published_at, m.found_at,
                s.intent, s.author_type, s.priority, s.reason, s.location, s.language
         ${from}
         WHERE ${where}
         ORDER BY ${order}
         LIMIT $9 OFFSET $10`,
        [...params, limit, offset]
      );
      const { rows: c } = await query(`SELECT count(*)::int AS n ${from} WHERE ${where}`, params);
      res.json({ items: rows, total: c[0].n, limit, offset });
    })
  );

  app.get(
    '/api/conversations/filters',
    requireAuth,
    wrap(async (req, res) => {
      const { shown, other } = await intentGroups(req.user.accountId);
      res.json({ intents: shown, other });
    })
  );

  app.get(
    '/api/conversations/summary',
    requireAuth,
    wrap(async (req, res) => {
      const { rows } = await query(
        `SELECT am.status, m.source, count(*)::int AS n
         FROM account_mentions am JOIN mentions m ON m.id = am.mention_id
         WHERE am.account_id = $1
         GROUP BY am.status, m.source`,
        [req.user.accountId]
      );
      res.json({ rows });
    })
  );

  app.get(
    '/api/conversations/priority-counts',
    requireAuth,
    wrap(async (req, res) => {
      const { rows } = await query(
        `SELECT s.priority, count(*)::int AS n
         FROM account_mentions am
         JOIN signals s ON s.account_mention_id = am.id
         WHERE am.account_id = $1 AND am.status = 'new'
         GROUP BY s.priority`,
        [req.user.accountId]
      );
      const counts = { high: 0, medium: 0, low: 0 };
      for (const r of rows) if (r.priority in counts) counts[r.priority] = r.n;
      res.json(counts);
    })
  );

  app.post(
    '/api/conversations/mark-reviewed',
    requireAuth,
    wrap(async (req, res) => {
      const f = filtersFrom(req.body || {});
      f.status = 'new';
      const { intent, otherIntents } = await resolveIntent(req.body || {}, req.user.accountId);
      const { where, params } = buildWhere(req.user.accountId, f, intent, otherIntents);

      const r = await query(
        `UPDATE account_mentions
         SET status = 'reviewed'
         WHERE id IN (
           SELECT am.id
           FROM account_mentions am
           JOIN mentions m ON m.id = am.mention_id
           JOIN monitors mo ON mo.id = am.monitor_id
           LEFT JOIN signals s ON s.account_mention_id = am.id
           WHERE ${where} AND am.status = 'new'
         )`,
        params
      );
      res.json({ updated: r.rowCount });
    })
  );

  app.get(
    '/api/conversations/:id',
    requireAuth,
    wrap(async (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid id' });
      const { rows } = await query(
        `SELECT am.id, am.status, am.matched_term, mo.name AS monitor_name,
                mo.mode AS monitor_mode,
                m.source, m.url, m.title, left(m.text, 6000) AS text,
                m.author, m.published_at, m.found_at,
                s.intent, s.author_type, s.priority, s.reason, s.location, s.language,
                s.metadata,
                o.id AS opportunity_id
         FROM account_mentions am
         JOIN mentions m ON m.id = am.mention_id
         JOIN monitors mo ON mo.id = am.monitor_id
         LEFT JOIN signals s ON s.account_mention_id = am.id
         LEFT JOIN opportunities o ON o.account_mention_id = am.id
         WHERE am.id = $1 AND am.account_id = $2`,
        [id, req.user.accountId]
      );
      if (!rows[0]) return res.status(404).json({ error: 'Not found' });
      res.json(rows[0]);
    })
  );

  app.patch(
    '/api/conversations/:id',
    requireAuth,
    wrap(async (req, res) => {
      const id = Number(req.params.id);
      const status = req.body?.status;
      if (!Number.isInteger(id) || !STATUSES.includes(status)) {
        return res.status(400).json({ error: 'Invalid id or status' });
      }
      const r = await query(
        `UPDATE account_mentions SET status = $1 WHERE id = $2 AND account_id = $3`,
        [status, id, req.user.accountId]
      );
      if (!r.rowCount) return res.status(404).json({ error: 'Not found' });
      res.json({ ok: true });
    })
  );
}
