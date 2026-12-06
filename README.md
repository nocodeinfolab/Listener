# Listener

Self-hosted social listening for Nigerian businesses, researchers and public figures. Watches the web and public social posts for your keywords on a schedule, stores matches in Postgres, and uses an LLM to sort them into signals, conversations, and opportunities you can act on.

## What it does

- Runs saved **monitors** (topics + context words + excluded words) on a schedule across multiple sources.
- Deduplicates new results, links each match back to the monitor that produced it, and stores them in Postgres.
- Classifies each conversation with an LLM and assigns a priority (brand / demand / policy / research prompts).
- Surfaces matches in a small dashboard: monitors, conversations, opportunities, insights.
- Optionally forwards qualified opportunities to a CRM via webhooks.

## Sources

| Source | How it fetches | Status |
|---|---|---|
| Web search | Serper (default), SerpApi, or Brave | ✅ |
| Facebook | Apify actor | ✅ |
| TikTok | Apify actor | ✅ |
| X / Twitter | `@the-convocation/twitter-scraper` | ✅ |
| Nairaland | Direct HTML scrape | ✅ |
| Reddit | — | ❌ not implemented (API access + ToS risk) |

## Features

| Area | Where |
|---|---|
| Monitors (keywords) | `src/routes/monitors.js`, `public/monitors.html` |
| Conversations | `src/routes/conversations.js`, `public/conversations.html` |
| Opportunities | `src/routes/opportunities.js`, `public/opportunities.html` |
| AI signal classification | `src/signals/worker.js`, `src/signals/prompts/*` |
| Monitor & pipeline modes | `src/pipeline/modes.js`, migrations `005`–`007` |
| Signup / login | `src/server.js`, migration `003`, `public/login.html`, `public/signup.html` |
| CRM webhooks | `src/webhooks/crm.js` |
| Term validation | `src/validation/terms.js` |

## Architecture

Four processes, run independently or together:

| Process | Command | Purpose |
|---|---|---|
| API server | `npm run api` | Express 5, sessions, static frontend |
| Scraper | `npm start` (loop) / `npm run once` | One full cycle across enabled channels |
| Nairaland | `npm run nairaland` | Direct scrape loop |
| Signals worker | `npm run signals` | LLM classification of new conversations |

`npm run dev` runs the scraper, Nairaland scraper, and signals worker together via `concurrently`. The API server runs separately.

## Data model

Migrations live in `db/migrations/` and apply in order:

| File | Adds |
|---|---|
| `migration.sql` | Base schema |
| `002_signals.sql` | Signal classification |
| `003_signup.sql` | User accounts |
| `004_opportunities.sql` | Opportunity records |
| `005_monitor_modes.sql` | Monitor modes |
| `006_brand_mode.sql` | Brand mode support |
| `007_pipeline_modes.sql` | Pipeline modes |

## Setup

Requires **Node 18+** and **Postgres**.

1. Create a database and a role that owns it. Adjust the port to match your server:

   ```bash
   sudo -u postgres psql -p 5432
   ```

   ```sql
   CREATE ROLE listener WITH LOGIN PASSWORD 'change-me';
   CREATE DATABASE listener OWNER listener;
   \q
   ```

2. Install dependencies:

   ```bash
   npm install
   ```

3. Configure:

   ```bash
   cp .env.example .env
   # edit .env — see Configuration below
   ```

4. Initialize the schema:

   ```bash
   npm run db:init
   ```

5. Create your first user:

   ```bash
   npm run user:create
   ```

6. Start the API server:

   ```bash
   npm run api
   ```

7. Start the background workers (separate terminals, or `npm run dev` for the three non-API processes):

   ```bash
   npm run signals     # LLM classification
   npm start           # scrape loop
   npm run nairaland   # Nairaland scrape loop
   ```

## Configuration

`.env.example` documents the base configuration. Key variables:

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Postgres connection string |
| `SEARCH_PROVIDER` | `serper` \| `serpapi` \| `brave` |
| `SERPER_API_KEY` / `SERPAPI_API_KEY` / `BRAVE_API_KEY` | One of these, matching the provider |
| `SEARCH_COUNTRY` | Two-letter country bias (default `ng`) |
| `LOOKBACK` | `day` \| `week` \| `month` |
| `CHANNELS` | Comma list of `web`, `facebook`, `x` |
| `POLL_INTERVAL_MINUTES` | Cycle interval (default `180`) |
| `MAX_ALERTS_PER_CYCLE` | Per-cycle cap (default `10`) |
| `RESULTS_PER_QUERY` | Results per search (default `10`) |
| `EXCLUDE_TERMS` | Comma list of phrases to silence |
| `SESSION_SECRET` | Required by Express sessions in production |
| `PORT` / `HOST` | API bind address (defaults `3000` / `127.0.0.1`) |
| `SIGNALS_EVERY_MINUTES` / `SIGNALS_BATCH` / `SIGNALS_DAILY_CAP` / `SIGNALS_CONCURRENCY` | Signals worker tuning |

Source-specific credentials (Apify for Facebook/TikTok, X auth for X, LLM key for signals) are read by the individual modules — search `src/` for `process.env.` to see the complete list for your build.

## npm scripts

| Script | Purpose |
|---|---|
| `db:init` | Apply migrations |
| `kw` | Keyword CLI |
| `stats` | Counts and status |
| `skip-pending` | Skip queued alerts |
| `user:create` | Create a user |
| `once` | Run one scrape cycle |
| `start` | Run scrape loop |
| `nairaland` | Nairaland scraper |
| `api` | API server |
| `signals` | Signals worker |
| `dev` | Scraper + Nairaland + signals together |
| `test:search` / `test:nairaland` / `test:signals` | Diagnostics |

## Limits

- **X / Twitter** — unofficial scraper against a logged-in account. Fragile and ToS-sensitive; use a burner account and move to the official API before scaling.
- **Facebook** — public, indexed posts only via Apify. Not a full firehose.
- **Nairaland** — direct scrape. Respect rate limits.
- **Reddit** — not implemented. Self-service API access closed Nov 2025; Responsible Builder Policy approval is required.
- **Search APIs** — cost scales with `keywords × channels × cycles`. Tune `RESULTS_PER_QUERY` and `POLL_INTERVAL_MINUTES`.

## Project layout

```
.env.example  Template for .env (all required vars documented)
package.json  Scripts, deps, engines
db/           Migrations (migration.sql, 002–007_*.sql)
public/       Dashboard — HTML pages, css/app.css, js/{shell,icons}.js
scripts/      One-off utilities (user create, icon build, probes)
src/
  index.js    Scraper loop entrypoint (npm start / npm run once)
  run.js      One scrape cycle (fetch, match, store)
  cli.js      CLI (db:init, kw, stats, skip-pending)
  server.js   Express app (API + sessions + static)
  config.js   Env parsing + requireEnv helper
  matching.js Keyword matching (buildKw, isRelevant, linkMention)
  queries.js  Shared DB queries
  channels.js Channel registry (web / facebook / x)
  providers/  Search adapters (serper, serpapi, brave)
  routes/     Express routes (monitors, conversations, opportunities)
  signals/    LLM classification (prompts/, worker, labels, classify)
  sources/    Source adapters (websearch dispatcher, facebook, tiktok, x, nairaland)
  pipeline/   Monitor and pipeline modes
  validation/ Term validation
  webhooks/   CRM forwarding
```
