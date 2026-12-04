import { searchChannel as websearch } from './sources/websearch.js';
import { searchX } from './sources/x.js';
import { searchFacebook } from './sources/facebook.js';
import { searchTikTok } from './sources/tiktok.js';

// Registry: channel name -> handler(kw, channelConfig) => Promise<Item[]>
// Item shape: { source, externalId, keyword, url, title, text, publishedAt, raw }
//
// Nairaland is NOT here. It runs on its own loop (src/sources/nairaland.js)
// and writes to `mentions` directly, because it polls boards rather than
// answering per-keyword searches.
const REGISTRY = {
  web: (kw, cfg) => websearch(kw, 'web', cfg),
  facebook: (kw, cfg) => searchFacebook(kw, cfg),
  'x-serp': (kw, cfg) => websearch(kw, 'x', cfg),
  x: (kw, cfg) => searchX(kw, cfg),
  tiktok: (kw, cfg) => searchTikTok(kw, cfg),
};

export async function dispatchChannel(kw, name, channelConfig = {}) {
  const fn = REGISTRY[name];
  if (!fn) {
    throw new Error(`Unknown channel "${name}". Known: ${Object.keys(REGISTRY).join(', ')}`);
  }
  return fn(kw, channelConfig);
}

export function knownChannels() {
  return Object.keys(REGISTRY);
}