import { pool, query } from '../db.js';
import { KINDS, validateSources, validateTermList } from '../validation/terms.js';

// Legal values match the monitors_mode_check constraint in the DB.
// A mode whose prompt file does not exist yet will still save here —
// the worker will refuse to label it, and that is a code concern, not a
// data-integrity one. See src/signals/prompts/index.js for what is implemented.
const MODES = ['demand', 'research', 'policy', 'brand'];

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const bad = (res, error) => res.status(400).json({ error });

const SELECT_MONITOR = `
  SELECT mo.id, mo.name, mo.goal, mo.geography, mo.include_unknown_location,
         mo.sources, mo.active, mo.mode, mo.created_at, mo.updated_at,
         COALESCE(
           json_agg(json_build_object('kind', t.kind, 'value', t.normalized)
                    ORDER BY t.kind, t.normalized) FILTER (WHERE t.id IS NOT NULL),
           '[]') AS terms
  FROM monitors mo
  LEFT JOIN monitor_terms t ON t.monitor_id = mo.id
  WHERE mo.account_id = $1`;

async function loadMonitor(accountId, id) {
  const { rows } = await query(`${SELECT_MONITOR} AND mo.id = $2 GROUP BY mo.id`, [accountId, id]);
  return rows[0] || null;
}

// Returns { ok: true, termsByKind } or { ok: false, error, value }.
function collectTerms(termsBody) {
  const termsByKind = {};
  for (const kind of KINDS) {
    const raw = termsBody?.[kind];
    const v = validateTermList(kind, Array.isArray(raw) ? raw : []);
    if (!v.ok) return { ok: false, error: `${kind}: ${v.error}`, value: v.value };
    termsByKind[kind] = v.terms;
  }
  return { ok: true, termsByKind };
}

export function registerMonitorRoutes(app, requireAuth) {
  app.get(
    '/api/monitors',
    requireAuth,
    wrap(async (req, res) => {
      const { rows } = await query(`${SELECT_MONITOR} GROUP BY mo.id ORDER BY mo.id`, [
        req.user.accountId,
      ]);
      res.json({ monitors: rows });
    })
  );

  app.get(
    '/api/monitors/:id',
    requireAuth,
    wrap(async (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) return bad(res, 'Invalid id');
      const m = await loadMonitor(req.user.accountId, id);
      if (!m) return res.status(404).json({ error: 'Not found' });
      res.json({ monitor: m });
    })
  );

  app.post(
    '/api/monitors',
    requireAuth,
    wrap(async (req, res) => {
      const accountId = req.user.accountId;
      const body = req.body || {};

      const name = String(body.name || '').trim();
      if (name.length < 1 || name.length > 80) return bad(res, 'Name must be 1–80 characters');

      const goal = body.goal == null ? null : String(body.goal).trim().slice(0, 1000);
      const geography = String(body.geography ?? 'Nigeria').trim().slice(0, 80) || 'Nigeria';
      const includeUnknown = body.include_unknown_location !== false;

      const mode = body.mode == null ? 'demand' : String(body.mode).trim().toLowerCase();
      if (!MODES.includes(mode)) return bad(res, `mode must be one of: ${MODES.join(', ')}`);

      const sv = validateSources(body.sources);
      if (!sv.ok) return bad(res, sv.error);

      const tv = collectTerms(body.terms);
      if (!tv.ok) return bad(res, `${tv.error} (${tv.value ?? ''})`.trim());
      if (tv.termsByKind.topic.length === 0) return bad(res, 'Add at least one topic');

      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        const { rows: accRows } = await client.query(
          `SELECT max_monitors FROM accounts WHERE id = $1`,
          [accountId]
        );
        const max = accRows[0]?.max_monitors ?? 0;
        const { rows: cnt } = await client.query(
          `SELECT count(*)::int AS n FROM monitors WHERE account_id = $1`,
          [accountId]
        );
        if (cnt[0].n >= max) {
          await client.query('ROLLBACK');
          return res.status(403).json({ error: `Your plan allows ${max} monitor(s)` });
        }

        const { rows: ins } = await client.query(
          `INSERT INTO monitors (account_id, name, goal, geography, include_unknown_location, sources, mode, active)
           VALUES ($1, $2, $3, $4, $5, $6, $7, true)
           RETURNING id`,
          [accountId, name, goal, geography, includeUnknown, sv.sources, mode]
        );
        const id = ins[0].id;

        for (const kind of KINDS) {
          for (const t of tv.termsByKind[kind]) {
            await client.query(
              `INSERT INTO monitor_terms (monitor_id, kind, value, normalized)
               VALUES ($1, $2, $3, $4)`,
              [id, kind, t.value, t.normalized]
            );
          }
        }

        await client.query('COMMIT');
        const monitor = await loadMonitor(accountId, id);
        res.status(201).json({ monitor });
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    })
  );

  app.patch(
    '/api/monitors/:id',
    requireAuth,
    wrap(async (req, res) => {
      const accountId = req.user.accountId;
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) return bad(res, 'Invalid id');
      const body = req.body || {};

      const patch = {};
      if (body.name !== undefined) {
        const name = String(body.name).trim();
        if (name.length < 1 || name.length > 80) return bad(res, 'Name must be 1–80 characters');
        patch.name = name;
      }
      if (body.goal !== undefined) {
        patch.goal = body.goal == null ? null : String(body.goal).trim().slice(0, 1000);
      }
      if (body.geography !== undefined) {
        const g = String(body.geography).trim().slice(0, 80);
        if (!g) return bad(res, 'Geography cannot be empty');
        patch.geography = g;
      }
      if (body.include_unknown_location !== undefined) {
        patch.include_unknown_location = !!body.include_unknown_location;
      }
      if (body.sources !== undefined) {
        const sv = validateSources(body.sources);
        if (!sv.ok) return bad(res, sv.error);
        patch.sources = sv.sources;
      }
      if (body.active !== undefined) {
        patch.active = !!body.active;
      }
      if (body.mode !== undefined) {
        const m = String(body.mode).trim().toLowerCase();
        if (!MODES.includes(m)) return bad(res, `mode must be one of: ${MODES.join(', ')}`);
        patch.mode = m;
      }

      let termsByKind = null;
      if (body.terms !== undefined) {
        const tv = collectTerms(body.terms);
        if (!tv.ok) return bad(res, `${tv.error} (${tv.value ?? ''})`.trim());
        if (tv.termsByKind.topic.length === 0) return bad(res, 'Add at least one topic');
        termsByKind = tv.termsByKind;
      }

      if (Object.keys(patch).length === 0 && !termsByKind) {
        return bad(res, 'Nothing to update');
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        const { rows: existing } = await client.query(
          `SELECT id FROM monitors WHERE id = $1 AND account_id = $2 FOR UPDATE`,
          [id, accountId]
        );
        if (!existing[0]) {
          await client.query('ROLLBACK');
          return res.status(404).json({ error: 'Not found' });
        }

        const cols = Object.keys(patch);
        if (cols.length) {
          const sets = cols.map((c, i) => `${c} = $${i + 1}`).join(', ');
          await client.query(
            `UPDATE monitors SET ${sets}, updated_at = now()
             WHERE id = $${cols.length + 1} AND account_id = $${cols.length + 2}`,
            [...cols.map((c) => patch[c]), id, accountId]
          );
        } else {
          await client.query(
            `UPDATE monitors SET updated_at = now() WHERE id = $1 AND account_id = $2`,
            [id, accountId]
          );
        }

        if (termsByKind) {
          await client.query(`DELETE FROM monitor_terms WHERE monitor_id = $1`, [id]);
          for (const kind of KINDS) {
            for (const t of termsByKind[kind]) {
              await client.query(
                `INSERT INTO monitor_terms (monitor_id, kind, value, normalized)
                 VALUES ($1, $2, $3, $4)`,
                [id, kind, t.value, t.normalized]
              );
            }
          }
        }

        await client.query('COMMIT');
        const monitor = await loadMonitor(accountId, id);
        res.json({ monitor });
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    })
  );
}
