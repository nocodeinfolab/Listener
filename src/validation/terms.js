// Shared term validator. Plain ES module: safe in Node and in the browser.
// Rules match the DB constraints on monitor_terms:
//   normalized ~ '^[a-z0-9]+( [a-z0-9]+){0,2}$'
//   char_length(normalized) BETWEEN 2 AND 30
//   kind IN ('topic','context','exclude')
// Keep this file free of Node-only imports so the Monitors editor can import it too.

export const MAX_TERM_WORDS = 3;
export const MIN_TERM_LENGTH = 2;
export const MAX_TERM_LENGTH = 30;

export const KINDS = ['topic', 'context', 'exclude'];

// The monitors table only allows these four. 'web' is used elsewhere but is
// not a valid monitor source.
export const MONITOR_SOURCES = ['x', 'facebook', 'tiktok', 'nairaland'];

const TERM_RE = /^[a-z0-9]+( [a-z0-9]+){0,2}$/;

export function normalizeTerm(input) {
  return String(input ?? '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
}

export function validateTerm(input) {
  const normalized = normalizeTerm(input);
  if (!normalized) return { ok: false, error: 'Term is empty' };
  if (normalized.split(' ').length > MAX_TERM_WORDS) {
    return { ok: false, error: `Use at most ${MAX_TERM_WORDS} words` };
  }
  if (normalized.length < MIN_TERM_LENGTH || normalized.length > MAX_TERM_LENGTH) {
    return { ok: false, error: `Term must be ${MIN_TERM_LENGTH}–${MAX_TERM_LENGTH} characters` };
  }
  if (!TERM_RE.test(normalized)) {
    return {
      ok: false,
      error: 'Use letters, digits and single spaces only (no quotes, operators, site: or URLs)',
    };
  }
  return { ok: true, normalized };
}

export function validateTermList(kind, values) {
  if (!KINDS.includes(kind)) return { ok: false, error: 'Unknown term kind' };
  if (!Array.isArray(values)) return { ok: false, error: 'Expected a list of terms' };
  const seen = new Set();
  const terms = [];
  for (const raw of values) {
    const r = validateTerm(raw);
    if (!r.ok) return { ok: false, error: r.error, value: String(raw) };
    if (seen.has(r.normalized)) continue;
    seen.add(r.normalized);
    terms.push({ kind, value: String(raw).trim(), normalized: r.normalized });
  }
  return { ok: true, terms };
}

export function validateSources(sources) {
  if (!Array.isArray(sources) || sources.length === 0) {
    return { ok: false, error: 'Pick at least one source' };
  }
  for (const s of sources) {
    if (!MONITOR_SOURCES.includes(s)) return { ok: false, error: `Unknown source: ${s}` };
  }
  return { ok: true, sources: [...new Set(sources)] };
}
