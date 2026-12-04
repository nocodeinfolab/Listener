import { config } from './config.js';
import { runCycle } from './run.js';
import { close } from './db.js';
import { sleep } from './util.js';

const once = process.argv.includes('--once');

async function safeCycle() {
  try {
    await runCycle();
  } catch (e) {
    console.error(new Date().toISOString(), 'cycle error:', e.message || e.code || e);
  }
}

process.on('SIGINT', async () => {
  await close().catch(() => {});
  process.exit(0);
});

if (once) {
  await safeCycle();
  await close();
} else {
  const jitterPct = Math.round(config.pollIntervalJitter * 100);
  console.log(
    `Listener started. Cycle every ~${config.pollIntervalMinutes} min (±${jitterPct}%).`
  );

  // Don't fire a cycle the moment the process starts. A burst immediately after
  // boot is a machine tell — real users don't begin interacting the instant
  // their laptop powers on.
  if (config.wakeDelayMaxMinutes > 0) {
    const wakeDelayMs = Math.random() * config.wakeDelayMaxMinutes * 60_000;
    console.log(`First cycle in ~${Math.round(wakeDelayMs / 60000)} min.`);
    await sleep(wakeDelayMs);
  }

  for (;;) {
    await safeCycle();
    const jitter = 1 + (Math.random() * 2 - 1) * config.pollIntervalJitter;
    const waitMs = Math.max(60_000, Math.round(config.pollIntervalMinutes * 60_000 * jitter));
    console.log(`Next cycle in ~${Math.round(waitMs / 60000)} min.`);
    await sleep(waitMs);
  }
}