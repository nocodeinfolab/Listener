import 'dotenv/config';
import { query, close } from '../db.js';
import { sleep } from '../util.js';
import { SEED_LABELS } from './labels.js';
import { classifyPost, clean } from './classify.js';

const EVERY_MIN = Math.max(1, parseInt(process.env.SIGNALS_EVERY_MINUTES || '10', 10));
const BATCH = Math.max(1, parseInt(process.env.SIGNALS_BATCH || '30', 10));
const DAILY_CAP = Math.max(1, parseInt(process.env.SIGNALS_DAILY_CAP || '300', 10));
const CONCURRENCY = Math.min(Math.max(parseInt(process.env.SIGNALS_CONCURRENCY || '3', 10), 1), 6);
const MAX_ATTEMPTS = 3;
const log = (...a) => console.log(new Date().toISOString(), ...a);

async function runPool(items, n, fn) {
  let i = 0;
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (i < items.length) await fn(items[i++]);
    })
  );
}

async function processAccount(accountId) {
  const { rows: today } = await query(
    `SELECT count(*)::int AS n FROM signals WHERE account_id = $1 AND created_at > now() - interval '24 hours'`,
    [accountId]
  );
  const room = DAILY_CAP - today[0].n;
  if (room <= 0) return { done: 0, failed: 0, fatal: false, capped: true };

  const { rows: pending } = await query(
    `SELECT am.id, m.source, m.title, left(m.text, 1000) AS text, mo.goal, mo.mode
     FROM account_mentions am
     JOIN mentions m ON m.id = am.mention_id
     JOIN monitors mo ON mo.id = am.monitor_id
     LEFT JOIN signals s ON s.account_mention_id = am.id
     LEFT JOIN signal_attempts a ON a.account_mention_id = am.id
     WHERE am.account_id = $1 AND am.status <> 'dismissed'
       AND s.account_mention_id IS NULL
       AND COALESCE(a.attempts, 0) < $2
       AND COALESCE(m.published_at, m.found_at) > now() - interval '14 days'
     ORDER BY COALESCE(m.published_at, m.found_at) DESC
     LIMIT $3`,
    [accountId, MAX_ATTEMPTS, Math.min(BATCH, room)]
  );
  if (!pending.length) return { done: 0, failed: 0, fatal: false };

  const { rows: mine } = await query(
    `SELECT intent FROM signals WHERE account_id = $1 GROUP BY intent ORDER BY count(*) DESC LIMIT 40`,
    [accountId]
  );
  const known = [...new Set([...SEED_LABELS, ...mine.map((r) => r.intent)])].filter((l) => l !== 'unclear');

  let done = 0, failed = 0, fatal = false;
  await runPool(pending, CONCURRENCY, async (r) => {
    if (fatal) return;
    const content = clean(`${r.title || ''} ${r.text || ''}`, 1000);
    try {
      if (!content) throw new Error('empty post');
      const s = await classifyPost({
        monitorMode: r.mode || 'demand',
        goal: r.goal,
        source: r.source,
        content,
        known,
      });
      await query(
        `INSERT INTO signals
           (account_mention_id, account_id, intent, author_type, priority, reason, location, language,
            model, prompt_version, metadata)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         ON CONFLICT (account_mention_id) DO NOTHING`,
        [r.id, accountId, s.intent, s.author_type, s.priority, s.reason, s.location, s.language,
         s.model, s.prompt_version, s.metadata]
      );
      if (s.intent !== 'unclear' && !known.includes(s.intent)) known.push(s.intent);
      done++;
    } catch (e) {
      if (e.fatal) { fatal = true; log('STOPPING:', e.message); return; }
      failed++;
      log(`conversation ${r.id}: ${e.message}${e.cause ? ' (' + (e.cause.code || e.cause.message) + ')' : ''}`);
      await query(
        `INSERT INTO signal_attempts (account_mention_id, attempts, last_error, last_at)
         VALUES ($1, 1, $2, now())
         ON CONFLICT (account_mention_id) DO UPDATE
           SET attempts = signal_attempts.attempts + 1, last_error = EXCLUDED.last_error, last_at = now()`,
        [r.id, clean(e.message, 200)]
      );
    }
  });
  return { done, failed, fatal };
}

export async function runOnce() {
  const { rows: accounts } = await query(`SELECT id FROM accounts ORDER BY id`);
  for (const a of accounts) {
    const r = await processAccount(a.id);
    log(`account ${a.id}: labelled ${r.done}, failed ${r.failed}${r.capped ? ' (daily cap reached)' : ''}`);
    if (r.fatal) return false;
  }
  return true;
}

async function main() {
  const once = process.argv.includes('--once');
  console.log(
    `Signals worker: batch ${BATCH}, ${CONCURRENCY} at a time, cap ${DAILY_CAP}/day per account` +
      (once ? ' (single pass)' : `, every ${EVERY_MIN} min`)
  );
  do {
    const ok = await runOnce();
    if (once) break;
    await sleep((ok ? EVERY_MIN : 60) * 60 * 1000);
  } while (true);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main()
    .catch((e) => { console.error('signals worker crashed:', e.message); process.exitCode = 1; })
    .finally(() => process.argv.includes('--once') && close());
}
