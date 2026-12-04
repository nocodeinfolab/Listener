import 'dotenv/config';

const int = (value, fallback) => {
  const n = parseInt(value ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

const float = (value, fallback) => {
  const n = parseFloat(value ?? '');
  return Number.isFinite(n) ? n : fallback;
};

const list = (value, fallback = '') =>
  (value ?? fallback)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

export const config = {
  databaseUrl:
    process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/listener',

  search: {
    provider: (process.env.SEARCH_PROVIDER || 'serper').toLowerCase(),
    country: (process.env.SEARCH_COUNTRY || 'ng').toLowerCase(),
    lookback: (process.env.LOOKBACK || 'week').toLowerCase(),
    resultsPerQuery: int(process.env.RESULTS_PER_QUERY, 10),
  },

  pollIntervalMinutes: int(process.env.POLL_INTERVAL_MINUTES, 180),
  // Cycle-to-cycle jitter as a fraction (0.25 = ±25%). Additive to the base interval.
  pollIntervalJitter: float(process.env.POLL_INTERVAL_JITTER, 0.25),
  // On `npm start`, wait a random 0..WAKE_DELAY_MAX_MINUTES before the first cycle.
  // Avoids the "burst right after boot" fingerprint. Set 0 to disable.
  wakeDelayMaxMinutes: int(process.env.WAKE_DELAY_MAX_MINUTES, 15),

  maxAlertsPerCycle: int(process.env.MAX_ALERTS_PER_CYCLE, 10),
  excludeTerms: list(process.env.EXCLUDE_TERMS).map((s) => s.toLowerCase()),
};

// Read a required secret only when it is actually needed, so commands that
// don't need it (like `kw list`) work without it.
export function requireEnv(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing ${name}. Add it to your .env file (see .env.example).`);
  }
  return value;
}