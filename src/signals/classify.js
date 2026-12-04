import { normalizeLabel } from './labels.js';
import { getPrompt } from './prompts/index.js';

const PRIORITIES = ['high', 'medium', 'low'];
const AUTHORS = ['individual', 'organisation', 'media'];
const THINKING_LEVELS = ['off', 'low', 'high', 'max'];

// Removes things that identify people before text leaves your server.
export function redact(s) {
  return s
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]')
    .replace(/\+?\d[\d\s().-]{7,}\d/g, '[number]')
    .replace(/@\w{2,}/g, '@user');
}

export function clean(s, max) {
  return String(s ?? '')
    .slice(0, max)
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
    .replace(/[\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const fatal = (msg) => Object.assign(new Error(msg), { fatal: true });

export async function classifyPost({ monitorMode = 'demand', goal, source, content, known }) {
  const key = process.env.DEEPSEEK_API_KEY;
  const model = process.env.DEEPSEEK_MODEL || 'deepseek-flash';
  const base = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/$/, '');
  const thinking = (process.env.DEEPSEEK_THINKING || 'off').toLowerCase();
  if (!key) throw fatal('DEEPSEEK_API_KEY is missing in .env');
  if (!model) throw fatal('DEEPSEEK_MODEL is missing in .env');
  if (!THINKING_LEVELS.includes(thinking)) throw fatal(`DEEPSEEK_THINKING must be one of: ${THINKING_LEVELS.join(', ')}`);

  const prompt = getPrompt(monitorMode);
  if (!prompt) throw new Error(`no prompt implemented for monitor mode "${monitorMode}"`);

  // Sanitise before handing off to the prompt. The prompt file only
  // decides wording, never safety.
  const safeGoal = clean(goal, 400);
  const safeContent = redact(content).replace(/<<<|>>>/g, ' ');

  const user = prompt.buildUserMessage({
    goal: safeGoal,
    source,
    known,
    content: safeContent,
  });

  const body = {
    model,
    response_format: { type: 'json_object' },
    messages: [{ role: 'system', content: prompt.SYSTEM }, { role: 'user', content: user }],
  };
  if (thinking === 'off') {
    body.thinking = { type: 'disabled' };
    body.temperature = 0;
    body.max_tokens = 600;
  } else {
    body.thinking = { type: 'enabled' };
    body.reasoning_effort = thinking;
    body.max_tokens = 3000;
  }

  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(90000),
  });
  if (!res.ok) {
    const err = new Error(`DeepSeek HTTP ${res.status}: ${clean(await res.text(), 150)}`);
    if ([401, 402, 403].includes(res.status)) err.fatal = true;
    throw err;
  }
  const data = await res.json();
  const choice = data.choices?.[0] || {};
  let out;
  try {
    out = JSON.parse(choice.message?.content);
  } catch {
    throw new Error(`bad JSON (finish_reason=${choice.finish_reason})`);
  }
  if (!PRIORITIES.includes(out.priority)) throw new Error('invalid priority from model');

  return {
    intent: normalizeLabel(out.intent) || 'unclear',
    author_type: AUTHORS.includes(out.author_type) ? out.author_type : 'unknown',
    priority: out.priority,
    reason: clean(out.reason, 160) || null,
    location: clean(out.location, 60) || null,
    language: clean(out.language, 20).toLowerCase() || null,
    // Prompt-version travels with the result, so the worker doesn't need
    // to know which prompt was used. Different modes version independently.
    prompt_version: prompt.PROMPT_VERSION,
    // Reserved for mode-specific extras. Null under demand.
    metadata: out.metadata && typeof out.metadata === 'object' ? out.metadata : null,
    model,
    usage: data.usage || {},
  };
}
