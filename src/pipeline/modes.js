// Single source of truth for pipeline modes. Imported by both the server
// (for status validation) and the browser (for column and action config).
// Do not add mode-specific logic anywhere else.

export const MODES = {
  demand: {
    key: 'demand',
    label: 'Demand',
    tagline: 'People asking for what you sell',
    statuses: [
      { value: 'new',       label: 'New',       tone: 'neutral' },
      { value: 'contacted', label: 'Contacted', tone: 'progress' },
      { value: 'responded', label: 'Responded', tone: 'progress' },
      { value: 'converted', label: 'Converted', tone: 'good' },
      { value: 'lost',      label: 'Lost',      tone: 'bad' },
    ],
    defaultStatus: 'new',
    columns: ['title', 'source', 'priority', 'status', 'follow_up_at'],
    metaFields: [
      { key: 'contact_handle', label: 'Contact' },
    ],
    hint: 'Track each lead through to a conversation or a sale.',
  },

  brand: {
    key: 'brand',
    label: 'Brand',
    tagline: 'Mentions of your brand and competitors',
    statuses: [
      { value: 'unacknowledged', label: 'Unacknowledged', tone: 'neutral' },
      { value: 'acknowledged',   label: 'Acknowledged',   tone: 'progress' },
      { value: 'responded',      label: 'Responded',      tone: 'progress' },
      { value: 'escalated',      label: 'Escalated',      tone: 'progress' },
      { value: 'ignored',        label: 'Ignored',        tone: 'bad' },
    ],
    defaultStatus: 'unacknowledged',
    columns: ['title', 'source', 'sentiment', 'role', 'status'],
    metaFields: [
      { key: 'sentiment',  label: 'Sentiment' },
      { key: 'role',       label: 'Role' },
      { key: 'brand',      label: 'Brand' },
      { key: 'competitor', label: 'Competitor' },
    ],
    hint: 'Decide what to respond to, escalate, or ignore.',
  },

  policy: {
    key: 'policy',
    label: 'Policy',
    tagline: 'Public discussion of issues and policies',
    statuses: [
      { value: 'flagged',   label: 'Flagged',   tone: 'neutral' },
      { value: 'reviewed',  label: 'Reviewed',  tone: 'progress' },
      { value: 'escalated', label: 'Escalated', tone: 'progress' },
      { value: 'responded', label: 'Responded', tone: 'progress' },
      { value: 'closed',    label: 'Closed',    tone: 'good' },
    ],
    defaultStatus: 'flagged',
    columns: ['title', 'source', 'stance', 'issue', 'status'],
    metaFields: [
      { key: 'stance',         label: 'Stance' },
      { key: 'issue',          label: 'Issue' },
      { key: 'affected_group', label: 'Affected group' },
    ],
    hint: 'Flag what needs a response and close the loop.',
  },

  research: {
    key: 'research',
    label: 'Research',
    tagline: 'Needs and frustrations in the author’s words',
    statuses: [
      { value: 'saved',      label: 'Saved',      tone: 'neutral' },
      { value: 'tagged',     label: 'Tagged',     tone: 'progress' },
      { value: 'referenced', label: 'Referenced', tone: 'progress' },
      { value: 'archived',   label: 'Archived',   tone: 'bad' },
    ],
    defaultStatus: 'saved',
    columns: ['title', 'source', 'category', 'status'],
    metaFields: [
      { key: 'need',     label: 'Need' },
      { key: 'category', label: 'Category' },
    ],
    hint: 'Build a corpus you can come back to.',
  },
};

export const MODE_KEYS = Object.keys(MODES);

export function getMode(key) {
  return MODES[key] || null;
}

export function isValidStatus(mode, status) {
  const m = getMode(mode);
  return !!(m && m.statuses.some((s) => s.value === status));
}

export function defaultStatus(mode) {
  return getMode(mode)?.defaultStatus || 'new';
}

export function statusLabel(mode, value) {
  const m = getMode(mode);
  return m?.statuses.find((s) => s.value === value)?.label || value;
}

export function statusTone(mode, value) {
  const m = getMode(mode);
  return m?.statuses.find((s) => s.value === value)?.tone || 'neutral';
}
