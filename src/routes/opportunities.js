import { query } from '../db.js';
import { pushOpportunity, sendTestEvent, generateSecret } from '../webhooks/crm.js';
import {
  MODE_KEYS,
  defaultStatus,
  getMode,
  isValidStatus,
} from '../pipeline/modes.js';

const PUSH_STATUSES = ['pending', 'pushed', 'failed', 'skipped'];
const PRIORITIES = ['high', 'medium', 'low'];

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const bad = (res, error) => res.status(400).json({ error });

function titleFor(mention) {
  const t = (mention.title || '').trim();
  if (t) return t.slice(0, 200);
  const text = (mention.snippet || '').trim().replace(/\s+/g, ' ');
  if (text) return text.slice(0, 200);
  return 'Untitled conversation';
}

export function registerOpportunityRoutes(app, requireAuth) {
  // -------------------------------------------------------------------------
  // Pipeline list. Mode-aware.
  // -------------------------------------------------------------------------
  app.get(
    '/api/opportunities',
    requireAuth,
    wrap(async (req, res) => {
      const mode = MODE_KEYS.includes(req.query.mode) ? req.query.mode : null;
      const pushStatus = PUSH_STATUSES.includes(req.query.push_status) ? req.query.push_status : null;

      // Status is only meaningful with a mode, because status values are
      // mode-specific.
      let status = null;
      if (mode && req.query.status) {
        const s = String(req.query.status).trim();
        if (isValidStatus(mode, s)) status = s;
      }

      const priority = PRIORITIES.includes(req.query.priority) ? req.query.priority : null;
      const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 30, 1), 100);
      const offset = Math.min(Math.max(parseInt(req.query.offset, 10) || 0, 0), 5000);

      const where = `
        o.account_id = $1
        AND ($2::text IS NULL OR o.mode = $2)
        AND ($3::text IS NULL OR o.status = $3)
        AND ($4::text IS NULL OR o.push_status = $4)
        AND ($5::text IS NULL OR s.priority = $5)`;
      const params = [req.user.accountId, mode, status, pushStatus, priority];

      const from = `
        FROM opportunities o
        JOIN account_mentions am ON am.id = o.account_mention_id
        JOIN mentions m ON m.id = am.mention_id
        JOIN monitors mo ON mo.id = am.monitor_id
        LEFT JOIN signals s ON s.account_mention_id = am.id`;

      const { rows } = await query(
        `SELECT o.id, o.title, o.status, o.mode, o.metadata, o.notes, o.follow_up_at,
                o.push_status, o.pushed_at, o.external_deal_id, o.external_system,
                o.last_push_error, o.priority_snapshot, o.created_at,
                am.id AS account_mention_id, am.matched_term, am.status AS mention_status,
                m.source, m.url, left(m.text, 300) AS snippet, m.author,
                m.published_at, m.found_at,
                mo.name AS monitor_name,
                s.intent, s.priority, s.reason, s.location, s.language
         ${from}
         WHERE ${where}
         ORDER BY o.created_at DESC
         LIMIT $6 OFFSET $7`,
        [...params, limit, offset]
      );
      const { rows: c } = await query(`SELECT count(*)::int AS n ${from} WHERE ${where}`, params);
      res.json({ items: rows, total: c[0].n, limit, offset });
    })
  );

  app.get(
    '/api/opportunities/:id',
    requireAuth,
    wrap(async (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) return bad(res, 'Invalid id');
      const { rows } = await query(
        `SELECT o.id, o.title, o.status, o.mode, o.metadata, o.notes, o.follow_up_at,
                o.push_status, o.pushed_at, o.external_deal_id, o.external_system,
                o.last_push_error, o.priority_snapshot, o.created_at,
                am.id AS account_mention_id, am.matched_term, am.status AS mention_status,
                m.source, m.url, m.title AS mention_title, left(m.text, 6000) AS text,
                m.author, m.published_at, m.found_at,
                mo.name AS monitor_name,
                s.intent, s.priority, s.reason, s.language, s.location
         FROM opportunities o
         JOIN account_mentions am ON am.id = o.account_mention_id
         JOIN mentions m ON m.id = am.mention_id
         JOIN monitors mo ON mo.id = am.monitor_id
         LEFT JOIN signals s ON s.account_mention_id = am.id
         WHERE o.id = $1 AND o.account_id = $2`,
        [id, req.user.accountId]
      );
      if (!rows[0]) return res.status(404).json({ error: 'Not found' });
      res.json(rows[0]);
    })
  );

  app.post(
    '/api/opportunities',
    requireAuth,
    wrap(async (req, res) => {
      const accountId = req.user.accountId;
      const accountMentionId = Number(req.body?.account_mention_id);
      if (!Number.isInteger(accountMentionId)) return bad(res, 'account_mention_id is required');

      // Load mention + monitor mode + signal priority in one go.
      const { rows: m } = await query(
        `SELECT am.id, m.title, left(m.text, 300) AS snippet, s.priority, mo.mode
         FROM account_mentions am
         JOIN mentions m ON m.id = am.mention_id
         JOIN monitors mo ON mo.id = am.monitor_id
         LEFT JOIN signals s ON s.account_mention_id = am.id
         WHERE am.id = $1 AND am.account_id = $2`,
        [accountMentionId, accountId]
      );
      if (!m[0]) return res.status(404).json({ error: 'Conversation not found' });

      const priority = m[0].priority || null;
      const title = titleFor(m[0]);
      const mode = m[0].mode || 'demand';
      const status = defaultStatus(mode);

      let oppId;
      try {
        const { rows } = await query(
          `INSERT INTO opportunities
             (account_id, account_mention_id, created_by, title, priority_snapshot,
              push_status, mode, status)
           VALUES ($1, $2, $3, $4, $5, 'pending', $6, $7)
           RETURNING id`,
          [accountId, accountMentionId, req.user.id, title, priority, mode, status]
        );
        oppId = rows[0].id;
      } catch (e) {
        if (e.code === '23505') {
          return res.status(409).json({ error: 'This conversation already has an opportunity' });
        }
        throw e;
      }

      // Auto-push if priority matches the connection's list.
      const { rows: conn } = await query(
        `SELECT auto_push_priorities FROM crm_connections
         WHERE account_id = $1 AND enabled = true`,
        [accountId]
      );
      const autoList = conn[0]?.auto_push_priorities || [];
      const shouldAuto = priority && autoList.includes(priority);

      let pushResult = null;
      if (shouldAuto) {
        pushResult = await pushOpportunity(oppId, accountId);
      } else {
        await query(
          `UPDATE opportunities SET push_status = 'skipped' WHERE id = $1 AND account_id = $2`,
          [oppId, accountId]
        );
      }

      const { rows: detail } = await query(
        `SELECT id, title, status, mode, metadata, push_status, pushed_at,
                external_deal_id, last_push_error
         FROM opportunities WHERE id = $1 AND account_id = $2`,
        [oppId, accountId]
      );
      res.status(201).json({ opportunity: detail[0], push: pushResult });
    })
  );

  // Update pipeline item: status, notes, follow-up, metadata.
  app.patch(
    '/api/opportunities/:id',
    requireAuth,
    wrap(async (req, res) => {
      const accountId = req.user.accountId;
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) return bad(res, 'Invalid id');

      const { rows: existing } = await query(
        `SELECT id, mode FROM opportunities WHERE id = $1 AND account_id = $2`,
        [id, accountId]
      );
      if (!existing[0]) return res.status(404).json({ error: 'Not found' });
      const mode = existing[0].mode;

      const body = req.body || {};
      const patch = {};

      if (body.status !== undefined) {
        const s = String(body.status).trim();
        if (!isValidStatus(mode, s)) {
          return bad(res, `status "${s}" is not valid for mode "${mode}"`);
        }
        patch.status = s;
      }
      if (body.notes !== undefined) {
        patch.notes = body.notes == null ? null : String(body.notes).slice(0, 4000);
      }
      if (body.follow_up_at !== undefined) {
        if (body.follow_up_at === null || body.follow_up_at === '') {
          patch.follow_up_at = null;
        } else {
          const d = new Date(body.follow_up_at);
          if (Number.isNaN(d.getTime())) return bad(res, 'follow_up_at is not a valid date');
          patch.follow_up_at = d;
        }
      }
      if (body.metadata !== undefined) {
        if (body.metadata === null) {
          patch.metadata = null;
        } else if (typeof body.metadata !== 'object' || Array.isArray(body.metadata)) {
          return bad(res, 'metadata must be an object or null');
        } else {
          patch.metadata = body.metadata;
        }
      }

      if (Object.keys(patch).length === 0) return bad(res, 'Nothing to update');

      const cols = Object.keys(patch);
      const sets = cols.map((c, i) => `${c} = $${i + 1}`).join(', ');
      const { rows } = await query(
        `UPDATE opportunities SET ${sets}, updated_at = now()
         WHERE id = $${cols.length + 1} AND account_id = $${cols.length + 2}
         RETURNING id, title, status, mode, metadata, notes, follow_up_at,
                   push_status, pushed_at, external_deal_id, last_push_error`,
        [...cols.map((c) => patch[c]), id, accountId]
      );
      res.json({ opportunity: rows[0] });
    })
  );

  // Manual CRM push (for low priority or retry after failure).
  app.post(
    '/api/opportunities/:id/push',
    requireAuth,
    wrap(async (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) return bad(res, 'Invalid id');
      const { rows } = await query(
        `SELECT id FROM opportunities WHERE id = $1 AND account_id = $2`,
        [id, req.user.accountId]
      );
      if (!rows[0]) return res.status(404).json({ error: 'Not found' });

      const result = await pushOpportunity(id, req.user.accountId);
      if (!result.ok) return res.status(502).json({ error: result.error || 'Push failed' });

      const { rows: detail } = await query(
        `SELECT id, title, status, mode, push_status, pushed_at, external_deal_id, last_push_error
         FROM opportunities WHERE id = $1 AND account_id = $2`,
        [id, req.user.accountId]
      );
      res.json({ opportunity: detail[0] });
    })
  );

  // -------------------------------------------------------------------------
  // CRM connection (webhook) — unchanged.
  // -------------------------------------------------------------------------

  app.get(
    '/api/crm/connection',
    requireAuth,
    wrap(async (req, res) => {
      const { rows } = await query(
        `SELECT id, url, secret, enabled, auto_push_priorities, weekly_cap,
                created_at, updated_at
         FROM crm_connections WHERE account_id = $1`,
        [req.user.accountId]
      );
      if (!rows[0]) return res.json({ connection: null });

      const list = rows[0].auto_push_priorities || [];
      const preview = { high: 0, medium: 0, low: 0, total: 0 };
      if (list.length) {
        const { rows: p } = await query(
          `SELECT s.priority, count(*)::int AS n
           FROM account_mentions am
           JOIN signals s ON s.account_mention_id = am.id
           WHERE am.account_id = $1
             AND am.status = 'new'
             AND am.created_at > now() - interval '30 days'
             AND s.priority = ANY($2)
           GROUP BY s.priority`,
          [req.user.accountId, list]
        );
        for (const r of p) {
          preview[r.priority] = r.n;
          preview.total += r.n;
        }
      }

      res.json({ connection: rows[0], preview });
    })
  );

  app.patch(
    '/api/crm/connection',
    requireAuth,
    wrap(async (req, res) => {
      const accountId = req.user.accountId;
      const body = req.body || {};
      const patch = {};

      if (body.url !== undefined) {
        const u = String(body.url).trim();
        if (u.length > 500) return bad(res, 'URL too long');
        try { new URL(u); } catch { return bad(res, 'Not a valid URL'); }
        patch.url = u;
      }
      if (body.enabled !== undefined) patch.enabled = !!body.enabled;
      if (body.auto_push_priorities !== undefined) {
        if (!Array.isArray(body.auto_push_priorities)) return bad(res, 'auto_push_priorities must be a list');
        for (const p of body.auto_push_priorities) {
          if (!PRIORITIES.includes(p)) return bad(res, `Unknown priority: ${p}`);
        }
        patch.auto_push_priorities = [...new Set(body.auto_push_priorities)];
      }
      if (body.weekly_cap !== undefined) {
        const n = parseInt(body.weekly_cap, 10);
        if (!Number.isInteger(n) || n < 1 || n > 1000) return bad(res, 'weekly_cap must be 1–1000');
        patch.weekly_cap = n;
      }
      if (body.regenerate_secret === true) {
        patch.secret = generateSecret();
      }

      const { rows: existing } = await query(
        `SELECT id FROM crm_connections WHERE account_id = $1`,
        [accountId]
      );

      if (!existing[0]) {
        if (!patch.url) return bad(res, 'url is required to create a connection');
        const secret = patch.secret || generateSecret();
        const { rows } = await query(
          `INSERT INTO crm_connections
             (account_id, url, secret, enabled, auto_push_priorities, weekly_cap)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id, url, secret, enabled, auto_push_priorities, weekly_cap, created_at, updated_at`,
          [
            accountId,
            patch.url,
            secret,
            patch.enabled ?? true,
            patch.auto_push_priorities ?? [],
            patch.weekly_cap ?? 100,
          ]
        );
        return res.status(201).json({ connection: rows[0] });
      }

      if (Object.keys(patch).length === 0) return bad(res, 'Nothing to update');
      const cols = Object.keys(patch);
      const sets = cols.map((c, i) => `${c} = $${i + 1}`).join(', ');
      const { rows } = await query(
        `UPDATE crm_connections SET ${sets}, updated_at = now()
         WHERE account_id = $${cols.length + 1}
         RETURNING id, url, secret, enabled, auto_push_priorities, weekly_cap, created_at, updated_at`,
        [...cols.map((c) => patch[c]), accountId]
      );
      res.json({ connection: rows[0] });
    })
  );

  app.post(
    '/api/crm/connection/test',
    requireAuth,
    wrap(async (req, res) => {
      const result = await sendTestEvent(req.user.accountId);
      if (!result.ok) return res.status(502).json({ error: result.error || 'Test failed', status: result.status });
      res.json({ ok: true, status: result.status });
    })
  );
}
