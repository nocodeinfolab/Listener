import 'dotenv/config';
import { runOnce } from './sources/nairaland.js';
import { close } from './db.js';

try {
  const r = await runOnce({ dryRun: true });
  console.log('fetched: ', r.fetched);
  console.log('fresh:   ', r.fresh);
  console.log('matched: ', r.matched);
  console.log('newestId:', r.newestId);
  console.log('(dry run — nothing saved, source_state not updated)');
} catch (e) {
  console.error('FAILED:', e.message);
  if (e.cause) console.error('cause:', e.cause);
} finally {
  await close().catch(() => {});
}