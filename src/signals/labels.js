// Generic starting labels. Edit this list as invented labels prove common.
export const SEED_LABELS = [
  'asking for recommendation',
  'complaint or problem',
  'sharing experience',
  'seeking advice',
  'promotion or advert',
  'news or announcement',
  'general discussion',
];

// Lowercase letters and spaces only, 3 to 30 characters, 1 to 4 words.
// Returns null if the label is not acceptable.
export function normalizeLabel(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.toLowerCase().replace(/[^a-z ]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (s.length < 3 || s.length > 30) return null;
  if (s.split(' ').length > 4) return null;
  return s;
}