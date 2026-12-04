import * as demand from './demand.js';
import * as research from './research.js';
import * as policy from './policy.js';
import * as brand from './brand.js';

// Add new modes here as their prompt files are created.
// The monitors_mode_check constraint in the DB allows more values than this
// map implements. That mismatch is deliberate: the DB says what is legal,
// the map says what is implemented. If a monitor carries a mode that has no
// prompt, classifyPost throws rather than silently falling back.
const PROMPTS = { demand, research, policy, brand };

export function getPrompt(mode) {
  return PROMPTS[mode] || null;
}

export function implementedModes() {
  return Object.keys(PROMPTS);
}
