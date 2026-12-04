// x-doctors.mjs — Nigerian medical profile harvest via Apify followers
//
// Run:  node x-doctors.mjs
// Cost: $0.10 per 1,000 profiles returned (plus small compute).
//
// The library route (getFollowers in @the-convocation/twitter-scraper) is dead:
// X moved Followers to POST, the library still uses GET, so it 404s.

import 'dotenv/config';
import { ApifyClient } from 'apify-client';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// ---------------------------------------------------------------------------
// CONFIG
// ---------------------------------------------------------------------------
const ACTOR = 'kaitoeasyapi/premium-x-follower-scraper-following-data';

const SEEDS = [
  { username: 'nationalnma',  label: 'Nigerian Medical Association', getFollowing: true  },
  { username: 'FMoHNigeria',  label: 'Federal Ministry of Health',   getFollowing: false },
];

const MAX_FOLLOWERS_PER_SEED = 500;
// FIX 1: actor requires maxFollowings >= 200 even when following is off.
const MAX_FOLLOWING_PER_SEED = 200;
const GET_FOLLOWERS = true;
const GET_FOLLOWING = false;

// FIX 2: resolve results/ relative to this script's own directory, not CWD.
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.join(SCRIPT_DIR, 'results');

// ---------------------------------------------------------------------------
// FILTERS
// ---------------------------------------------------------------------------
const MEDICAL_PATTERNS = [
  /\bdoctors?\b/i,
  /\bdr\.?\b/i,
  /\bm\.?d\.?\b/i,
  /\bmedical\b/i,
  /\bhealth\b/i,
  /\bmbbs\b/i,
  /\bmbchb\b/i,
  /\bphysician\b/i,
  /\bsurgeon\b/i,
  /\bpharmacist\b/i,
  /\bnurse\b/i,
  /\bclinician\b/i,
];

const NIGERIA_TERMS = [
  'nigeria','naija','lagos','abuja','port harcourt','ibadan','kano','enugu',
  'calabar','jos','kaduna','benin city','owerri','abeokuta','uyo','ilorin',
  'asaba','onitsha','warri','maiduguri','sokoto','zaria','akure','osogbo',
  'luth','uch','oautch','abuth','fmohnigeria','nhis','nma',
];

const isMedical  = (b = '') => MEDICAL_PATTERNS.some((r) => r.test(b));
const isNigerian = (b = '') => NIGERIA_TERMS.some((t) => b.toLowerCase().includes(t));

// ---------------------------------------------------------------------------
// DEFENSIVE FIELD EXTRACTION
// ---------------------------------------------------------------------------
function pick(obj, ...keys) {
  if (!obj || typeof obj !== 'object') return undefined;
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null) return obj[k];
    if (k.includes('.')) {
      const parts = k.split('.');
      let v = obj;
      for (const p of parts) { v = v?.[p]; if (v === undefined) break; }
      if (v !== undefined && v !== null) return v;
    }
  }
  return undefined;
}

function normalizeProfile(p) {
  if (!p || typeof p !== 'object') return null;

  const username =
    pick(p, 'username', 'screen_name', 'screenName', 'userName',
            'user.username', 'user.screen_name', 'authorMeta.name') || null;
  if (!username) return null;

  const bio =
    pick(p, 'biography', 'bio', 'description', 'user.biography',
            'user.description', 'authorMeta.signature') || '';

  const followers =
    pick(p, 'followersCount', 'followers_count', 'followers',
            'user.followersCount', 'authorMeta.fans') ?? 0;

  return {
    username: String(username),
    bio: String(bio).replace(/\s+/g, ' ').trim(),
    followers: Number(followers) || 0,
    url: `https://x.com/${username}`,
  };
}

// ---------------------------------------------------------------------------
// APIFY
// ---------------------------------------------------------------------------
let client = null;
function getClient() {
  if (!client) {
    const token = process.env.APIFY_TOKEN;
    if (!token) throw new Error('APIFY_TOKEN missing from .env');
    client = new ApifyClient({ token });
  }
  return client;
}

async function fetchFollowersForSeed(seed) {
  const input = {
    user_names: [seed.username],
    getFollowers: GET_FOLLOWERS,
    maxFollowers: MAX_FOLLOWERS_PER_SEED,
    // FIX 1: always present, even when getFollowing is false.
    getFollowing: GET_FOLLOWING,
    maxFollowings: MAX_FOLLOWING_PER_SEED,
  };
  if (seed.userId) input.user_ids = [seed.userId];

  console.log(`  input:`, JSON.stringify(input));

  const run = await getClient().actor(ACTOR).call(input);
  const { items } = await getClient().dataset(run.defaultDatasetId).listItems();
  return items;
}

// ---------------------------------------------------------------------------
// MAIN
// ---------------------------------------------------------------------------
export async function harvestFollowers() {
  const collected = new Map();
  const errors = [];

  for (const seed of SEEDS) {
    console.log(`\n== ${seed.label} (@${seed.username}) ==`);
    try {
      const raw = await fetchFollowersForSeed(seed);
      console.log(`  actor returned ${raw.length} raw records`);
      if (raw.length && raw[0]) {
        console.log(`  sample keys: ${Object.keys(raw[0]).slice(0, 12).join(', ')}…`);
      }

      let scanned = 0, medical = 0, nigeria = 0, added = 0;
      for (const rec of raw) {
        scanned++;
        const prof = normalizeProfile(rec);
        if (!prof) continue;
        if (!isMedical(prof.bio)) continue;
        medical++;
        if (!isNigerian(prof.bio)) continue;
        nigeria++;

        if (collected.has(prof.username)) continue;
        collected.set(prof.username, { ...prof, source: `@${seed.username}` });
        added++;
      }
      console.log(`  scanned ${scanned} | medical ${medical} | nigeria ${nigeria} | +${added} new | total ${collected.size}`);
    } catch (e) {
      console.error(`  ${seed.label} failed: ${e.message}`);
      errors.push({ seed: seed.label, error: e.message });
    }
  }

  const rows = [...collected.values()].sort((a, b) => b.followers - a.followers);

  await mkdir(OUT_DIR, { recursive: true });
  const stamp = new Date().toISOString().slice(0, 10);
  const base = path.join(OUT_DIR, `x-followers-${stamp}`);

  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const header = ['username', 'bio', 'followers', 'source', 'url'];
  const csv = [
    header.join(','),
    ...rows.map((r) => header.map((h) => esc(r[h])).join(',')),
  ].join('\n');

  await writeFile(`${base}.csv`, csv);
  await writeFile(`${base}.json`, JSON.stringify({ rows, errors }, null, 2));
  await writeFile(`${base}.handles.txt`, rows.map((r) => r.username).join('\n'));

  const html = `<!doctype html><meta charset="utf-8"><title>X Nigerian medical profiles</title>
<style>
  body{font:15px system-ui;max-width:1000px;margin:2em auto;padding:0 1em;color:#111}
  h2{margin-top:0}
  tr:nth-child(odd){background:#f6f6f6}
  td{padding:6px 8px;vertical-align:top;border-bottom:1px solid #eee}
  a{color:#0a66c2;text-decoration:none}
  .n{text-align:right;font-variant-numeric:tabular-nums}
</style>
<h2>${rows.length} Nigerian medical profiles</h2>
<p style="color:#666">${errors.length ? `${errors.length} seed(s) failed — see JSON for details.` : 'All seeds completed.'}</p>
<table>
<thead><tr><th>handle</th><th>bio</th><th class="n">followers</th><th>source</th></tr></thead>
<tbody>
${rows.map((r) => `<tr>
  <td><a href="${r.url}" target="_blank">@${r.username}</a></td>
  <td>${r.bio.replace(/</g, '&lt;')}</td>
  <td class="n">${r.followers.toLocaleString()}</td>
  <td><code>${r.source}</code></td>
</tr>`).join('\n')}
</tbody></table>`;
  await writeFile(`${base}.html`, html);

  console.log(`\n=== ${rows.length} unique profiles → ${base}.{csv,json,html,handles.txt} ===`);
  for (const r of rows.slice(0, 40)) {
    console.log(`${r.followers.toString().padStart(8)}  @${r.username}  [${r.source}]`);
    console.log(`          ${r.bio.slice(0, 110)}`);
  }
  if (rows.length > 40) console.log(`… ${rows.length - 40} more in the CSV/HTML.`);

  return rows;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  harvestFollowers().catch((e) => {
    console.error('harvest crashed:', e);
    process.exit(1);
  });
}