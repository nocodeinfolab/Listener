import crypto from 'node:crypto';
import { query } from '../db.js';

const PAYLOAD_VERSION = '1';
const TIMEOUT_MS = 10_000;
const MAX_TEXT = 6000;

export function generateSecret() {
  return crypto.randomBytes(32).toString('hex');
}

function sign(secret, body) {
  return crypto.createHmac('sha256', secret).update(body).digest('hex');
}

// Loads an opportunity together with everything needed for a payload.
async function loadOpportunity(accountId, opportunityId) {
  const { rows } = await query(
    `SELECT o.id, o.push_status, o.priority_snapshot, o.external_deal_id,
            o.external_system, o.created_at,
            am.id AS mention_id, am.matched_term,
            m.source, m.url, m.title, m.author, m.published_at, m.found_at,
            left(m.text, $3) AS text,
            s.intent, s.priority, s.reason, s.language, s.location,
            mo.id AS monitor_id, mo.name AS monitor_name,
            a.name AS account_name
     FROM opportunities o
     JOIN account_mentions am ON am.id = o.account_mention_id
     JOIN mentions m ON m.id = am.mention_id
     JOIN monitors mo ON mo.id = am.monitor_id
     JOIN accounts a ON a.id = o.account_id
     LEFT JOIN signals s ON s.account_mention_id = am.id
     WHERE o.id = $1 AND o.account_id = $2`,
    [opportunityId, accountId, MAX_TEXT]
  );
  return rows[0] || null;
}

async function loadConnection(accountId) {
  const { rows } = await query(
    `SELECT id, url, secret, enabled, auto_push_priorities, weekly_cap
     FROM crm_connections WHERE account_id = $1`,
    [accountId]
  );
  return rows[0] || null;
}

async function countPushesThisWeek(connectionId) {
  const { rows } = await query(
    `SELECT count(*)::int AS n FROM webhook_deliveries
     WHERE connection_id = $1
       AND succeeded = true
       AND attempted_at > now() - interval '7 days'`,
    [connectionId]
  );
  return rows[0].n;
}

function buildPayload(event, row, accountName) {
  const payload = {
    version: PAYLOAD_VERSION,
    event,
    event_id: crypto.randomUUID(),
    occurred_at: new Date().toISOString(),
    account: { id: row.account_id ?? null, name: accountName },
    opportunity: {
      id: row.id,
      stage: 'new',
      external_deal_id: row.external_deal_id || null,
      external_system: row.external_system || null,
    },
    conversation: {
      source: row.source,
      url: row.url,
      title: row.title || null,
      author_handle: row.author || null,
      author_display: row.author || null,
      text: row.text || null,
      posted_at: row.published_at,
      found_at: row.found_at,
    },
    signal: row.intent || row.priority
      ? {
          intent: row.intent || null,
          priority: row.priority || null,
          reason: row.reason || null,
          language: row.language || null,
        }
      : null,
    monitor: {
      id: row.monitor_id,
      name: row.monitor_name,
      matched_term: row.matched_term,
    },
  };
  return payload;
}

async function logDelivery(connectionId, opportunityId, event, eventId, url, statusCode, body, succeeded) {
  await query(
    `INSERT INTO webhook_deliveries
       (connection_id, opportunity_id, event, event_id, url, status_code, response_body, succeeded)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [connectionId, opportunityId, event, eventId, url, statusCode, body?.slice(0, 2000) || null, succeeded]
  );
}

// Push one opportunity. Returns { ok, status, error }.
// Never throws on network errors — writes failure to the row and returns.
export async function pushOpportunity(opportunityId, accountId, event = 'opportunity.created') {
  const conn = await loadConnection(accountId);
  if (!conn || !conn.enabled) {
    return { ok: false, error: 'No CRM connection configured or enabled' };
  }

  // Weekly cap check. Only counts successful deliveries from the last 7 days.
  const used = await countPushesThisWeek(conn.id);
  if (used >= conn.weekly_cap) {
    await query(
      `UPDATE opportunities SET push_status = 'failed', last_push_error = $2 WHERE id = $1 AND account_id = $3`,
      [opportunityId, `Weekly cap reached (${used}/${conn.weekly_cap})`, accountId]
    );
    return { ok: false, error: 'Weekly cap reached' };
  }

  const row = await loadOpportunity(accountId, opportunityId);
  if (!row) return { ok: false, error: 'Opportunity not found' };

  const payload = buildPayload(event, { ...row, account_id: accountId }, row.account_name);
  const body = JSON.stringify(payload);
  const signature = sign(conn.secret, body);

  let statusCode = null;
  let responseBody = '';
  let succeeded = false;
  let error = null;

  try {
    const res = await fetch(conn.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Listener-Event': event,
        'X-Listener-Event-Id': payload.event_id,
        'X-Listener-Signature': `sha256=${signature}`,
      },
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    statusCode = res.status;
    responseBody = await res.text().catch(() => '');
    succeeded = res.ok;

    // Try to pick up a deal id the CRM echoes back in JSON.
    let externalDealId = null;
    let externalSystem = null;
    if (succeeded && responseBody) {
      try {
        const parsed = JSON.parse(responseBody);
        externalDealId = parsed?.deal_id || parsed?.id || null;
        externalSystem = parsed?.system || null;
      } catch { /* not JSON, that's fine */ }
    }

    await query(
      `UPDATE opportunities
         SET push_status = $2,
             pushed_at   = CASE WHEN $2 = 'pushed' THEN now() ELSE pushed_at END,
             external_deal_id = COALESCE($3, external_deal_id),
             external_system  = COALESCE($4, external_system),
             last_push_error  = $5
       WHERE id = $1 AND account_id = $6`,
      [
        opportunityId,
        succeeded ? 'pushed' : 'failed',
        externalDealId,
        externalSystem,
        succeeded ? null : `HTTP ${statusCode}`,
        accountId,
      ]
    );
  } catch (e) {
    error = e.name === 'TimeoutError' ? 'Request timed out' : (e.code || e.message || 'Network error');
    await query(
      `UPDATE opportunities SET push_status = 'failed', last_push_error = $2 WHERE id = $1 AND account_id = $3`,
      [opportunityId, error, accountId]
    );
  }

  await logDelivery(conn.id, opportunityId, event, payload.event_id, conn.url, statusCode, responseBody || error, succeeded);

  return succeeded ? { ok: true, status: statusCode } : { ok: false, status: statusCode, error };
}

// Sends a minimal test event, no opportunity involved. Returns { ok, status, error }.
export async function sendTestEvent(accountId) {
  const conn = await loadConnection(accountId);
  if (!conn) return { ok: false, error: 'No CRM connection configured' };

  const payload = {
    version: PAYLOAD_VERSION,
    event: 'test',
    event_id: crypto.randomUUID(),
    occurred_at: new Date().toISOString(),
    account: { id: accountId, name: null },
    message: 'This is a test event from Listener. If you can read this, your endpoint is connected.',
  };
  const body = JSON.stringify(payload);
  const signature = sign(conn.secret, body);

  let statusCode = null;
  let responseBody = '';
  let succeeded = false;
  let error = null;

  try {
    const res = await fetch(conn.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Listener-Event': 'test',
        'X-Listener-Event-Id': payload.event_id,
        'X-Listener-Signature': `sha256=${signature}`,
      },
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    statusCode = res.status;
    responseBody = await res.text().catch(() => '');
    succeeded = res.ok;
  } catch (e) {
    error = e.name === 'TimeoutError' ? 'Request timed out' : (e.code || e.message || 'Network error');
  }

  await logDelivery(conn.id, null, 'test', payload.event_id, conn.url, statusCode, responseBody || error, succeeded);

  return succeeded ? { ok: true, status: statusCode } : { ok: false, status: statusCode, error };
}