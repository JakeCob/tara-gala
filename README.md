# Tara Gala

Door-to-door trip planner for Philippine provincial bus travel. MVP: Manila to Baguio.
See `CLAUDE.md` for scope, rules and the build schedule.

## Layout

| Folder | What |
| --- | --- |
| `supabase/schema.sql` | Database schema + seed operators/terminals. Run once in the Supabase SQL editor. |
| `api/` | FastAPI backend (deployed on Railway) |
| `data/` | CSV templates you fill by hand + `load_data.py` to load them into Supabase |
| `web/` | Next.js + Tailwind PWA |
| `scraper/` | Victory Liner scraper (block 1, timeboxed) |

## 1. Database
1. Create a Supabase project.
2. SQL editor: paste `supabase/schema.sql`, run once.

   **Migrations.** A fresh project needs only `schema.sql`. An existing database (one that already ran `schema.sql`) also needs each file in `supabase/migrations/` that it hasn't had yet, pasted into the SQL editor in filename order (`YYYY-MM-DD_tgNN_name.sql`). Each one is safe to re-run. When you change the schema, update `schema.sql` *and* add a migration.
3. Copy `.env.example` to `.env` and set `DATABASE_URL` to the full session pooler URI (Connect button in Supabase). Write the password straight into the URI, not as `${VAR}`, and URL-encode special characters in it (`@` is `%40`, `#` is `%23`, `/` is `%2F`).

## 2. Python setup (once)
From the repo root. On Ubuntu/Debian, install `python3-venv` first if `venv` complains.

```bash
python3 -m venv .venv
source .venv/bin/activate            # run this in every new terminal
pip install -r api/requirements.txt
```

## 3. Enter schedule data
Fill the CSVs in `data/` from each operator's own site or Facebook page (see `data/README.md`), then:

```bash
python data/load_data.py --dry-run   # validate only
python data/load_data.py             # load into Supabase
```

Re-running is safe: rows are matched and updated, not duplicated.

`--database-url` still works but warns: it shows the password in `ps`. Prefer `DATABASE_URL` (env or repo `.env`).

Pre-made itineraries (the planner fallback) load the same way from `data/premade_itineraries.json`: `python data/load_premade.py --dry-run`, then without `--dry-run`. See `data/README.md`.

## 4. Victory Liner scraper
Pulls the next 14 days of Victory Liner trips in both directions (Cubao, Pasay, Caloocan, Sampaloc to Baguio, and Baguio back to each) from their public booking API: 112 requests, one at a time, 2 seconds apart, so a run takes about 4 to 5 minutes. That's kept on purpose: it's an unattended 4am cron job, and 2s is the polite rate for a public API.

```bash
python scraper/victory_liner.py --dry-run                 # fetch, show what would change, roll back
python scraper/victory_liner.py                           # upsert
python scraper/victory_liner.py --direction to-baguio     # one direction only: to-baguio or from-baguio (56 requests)
```

- Rows are saved with `source = 'scraped'`. Trips that stop appearing are set inactive (`is_active = false`) under the **Stable rows** rule below, and only in the direction(s) the run fetched. A `--direction to-baguio` run never deactivates Baguio to Manila trips, and vice versa. Trips with `source = 'manual'` are never touched.
- Any failed request, unknown bus type or unexpected response shape writes nothing and exits non-zero.
- A missing operator or terminal seed fails the run with nothing written. Run the `supabase/schema.sql` seeds.
- `--database-url` still works but warns: it shows the password in `ps`. Prefer `DATABASE_URL` (env or repo `.env`). The daily run below refuses the flag and reads a root-only env file instead.
- If a fetched direction comes back with no trips at all, the whole run aborts with nothing written (both directions) and exits non-zero. If the reverse direction keeps failing, run with `--direction to-baguio` until it's fixed. While runs abort, outbound `last_verified_at` stops advancing.
- The Baguio to Pasay, Caloocan and Sampaloc API codes are assumed to match the outbound ones; only Baguio to Cubao was checked live. The first live `--dry-run` confirms them: a wrong code fails the run, or prints `WARNING: no trips at all for BAGUIO->...`.
- One route per terminal pair + class. Express and Inner Cities share a class, so the route keeps the longest running time and lists each branding's own time in `routes.notes`.
- **One-off trips.** A departure is saved as weekly only for weekdays it was seen on *every* time in the 14-day window. Two exceptions:
  - **Today:** today counts only for departures more than 3 hours after the scrape (`TODAY_MARGIN`), because earlier buses may already have left.
  - **Empty dates:** a date on which a route returned no trips at all is ignored, and printed as `WARNING: no trips at all for <leg> on <date>`.

  Any other date a departure was seen on is saved for that date only (`valid_from = valid_to`), so a holiday extra on Sat Oct 31 never shows up on Sat Nov 7. Each one prints a `one-off:` line, a weekly trip whose weekdays change prints a `weekly:` line, and every trip set inactive prints a `deactivated:` line (after the commit, so a failed run lists nothing). This rule shapes a departure's first rows; after that, **Stable rows** applies. Known gaps: an early extra (within 3 hours of the scrape) seen only on the same weekday next week is still saved as weekly; and after a manual run at another hour, the next 4am run is the one that counts. Keep the cron at 4am for that reason.

- **Stable rows.** Saved plans hold trip ids, and a sold-out trip simply vanishes from Victory Liner's API, so a date that's not listed isn't a cancellation, and a sold-out date doesn't get relisted (TG-60).
  - A weekly row keeps its id and its days. It gains weekdays, and no scrape takes one off it, even with every date of that weekday missing. Only a manual row (below) or the whole departure retiring removes a weekday.
  - A dated row that's not listed stays until its date passes, as long as the departure is listed on some other date.
  - A departure not listed anywhere in the window is set inactive after 3 days without a sighting (`RETIRE_AFTER_DAYS`). `last_verified_at` is the last time it was listed, so "Checked" stays honest on a kept row. It comes back on the same row if it reappears.
  - A dated row is replaced when the weekly row takes over its weekday, and goes once its date has passed. Rows kept this way print a `not listed:` line and count in the run's summary.
  - The trade-off: a weekly trip truly cancelled on one date still shows on that date, and a weekday Victory Liner really dropped keeps showing until the whole departure retires. Both carry their "Checked" date and the "confirm with the operator" note, and the `not listed:` line names the dates, because a weekly row can't skip a single date and the API can't tell sold out from cancelled.
- **Manual rows win only their own dates.** No scraped row runs on a date a manual row covers, and a scraped one-off on such a date goes at once. A dated manual row takes its weekday off the scraped weekly row, because that row can't skip one date; the departure's other dates of that weekday stay as dated rows, and the weekday returns once the manual date has passed.
- **Plans re-resolve after each scrape.** The daily run reloads every file in `data/itineraries/` with `data/load_itinerary.py`, then `data/load_premade.py`, so saved plans point at the current rows by natural key. When several rows match, the single manual row wins. A loader failure leaves that plan as it was and logs a `WARNING`; the scrape still counts as a success. The loaders write only `itineraries`, in place by `share_slug`, so `trip_sessions` never changes.

### Daily run (cron)
The VPS runs the scrape every day at **04:00 Manila**. The VPS clock is UTC and Manila is UTC+8 with no daylight saving, so that is **20:00 UTC** the day before. TG-9's same-day rule assumes a 04:00 run, so don't move it.

Cron runs `scraper/cron.sh`, installed as `/usr/local/sbin/tara-gala-scrape`. Each run it:
- takes a lock, so two runs never overlap;
- reads `DATABASE_URL` from `/root/.config/tara-gala-scraper.env`, which must be mode 600 and owned by root. The file is **parsed, not sourced** (the one intended difference from the ticket): a password with `$`, `'`, `&` or spaces arrives intact, and nothing in the file is executed. The value is never printed, and the wrapper refuses a database URL passed on the command line;
- fetches `main` over https into a private mirror under `/var/lib/tara-gala-scraper` and runs an export of it, never a working checkout, so merged scraper changes (TG-9) are picked up with no edit. If GitHub is down it warns and reruns the previous export;
- keeps its own venv there, reinstalled only when `api/requirements.txt` changes;
- after a successful real run (not `--dry-run`), reloads the saved plans (see **Plans re-resolve** above);
- logs `START`, `END rc=…`, and any `FAILED`, `WARNING` or `SKIPPED` line, plus the scraper's own output, to `/var/log/tara-gala-scraper.log`. It warns when the last successful scrape is more than 36 hours old.

**Owner steps** (as root on the VPS; nothing here is installed automatically):

1. Create the env file. The value is the Supabase project's session pooler URI (Supabase dashboard → the `tara-gala` project → **Connect** → Session pooler). The database moved from Railway to Supabase on 2026-11-01. Never take it from a project in another organisation. Paste it in the editor, never on the command line, so it stays out of your shell history:
   ```sh
   mkdir -p -m 700 /root/.config
   install -m 600 /dev/null /root/.config/tara-gala-scraper.env
   nano /root/.config/tara-gala-scraper.env      # exactly one line: DATABASE_URL=postgresql://...
   stat -c '%a %U %s bytes' /root/.config/tara-gala-scraper.env   # expect 600 root and a size above 0; don't print the file
   ```
   Write the line with no quotes and no trailing space: the wrapper uses everything after `DATABASE_URL=` as-is (it strips only a Windows line ending), so a quote or a trailing space would end up inside the URL and the run would fail late with `rc=1`.
2. Install the wrapper and the log rotation from `main` (not from whatever branch the checkout is on):
   ```sh
   cd /root/projects/personal/tara-gala && git fetch -q origin main
   git show origin/main:scraper/cron.sh | install -m 755 /dev/stdin /usr/local/sbin/tara-gala-scrape
   git show origin/main:scraper/logrotate.conf | install -m 644 /dev/stdin /etc/logrotate.d/tara-gala-scraper
   ```
   The scraper code updates itself every run, but the wrapper doesn't: after a merged change to `scraper/cron.sh`, run this step again.
3. Try it: a dry run fetches everything (about 5 minutes), builds the venv and writes nothing:
   ```sh
   tara-gala-scrape --dry-run >> /var/log/tara-gala-scraper.log 2>&1; echo rc=$?
   ```
4. Schedule it: run `crontab -e` as root and add these two lines:
   ```cron
   # Tara Gala: Victory Liner scrape at 04:00 Manila = 20:00 UTC (the VPS clock is UTC). TG-9 assumes 04:00; don't move it.
   0 20 * * * /usr/local/sbin/tara-gala-scrape >> /var/log/tara-gala-scraper.log 2>&1
   ```
   Check with `crontab -l | grep tara-gala`. If the VPS time zone ever changes from UTC (`timedatectl`), recompute the hour.

**Reading the log:** `grep -E 'START|END|FAILED|WARNING|SKIPPED' /var/log/tara-gala-scraper.log | tail`. Every run has a `START sha=…` line and an `END rc=…` line; a failed run ends with `FAILED`. Run one by hand any time with `tara-gala-scrape` (or `tara-gala-scrape --dry-run`), but not within 10 minutes of 20:00 UTC. The wrapper accepts only `--dry-run` and `--direction <both|to-baguio|from-baguio>`, spelled out in full.

| Exit | Meaning |
|---|---|
| `0` | ok |
| `1` | the scraper failed (any non-zero exit from the scraper is passed through as-is) |
| `2` | config or venv: env file missing, wrong mode or owner, no `DATABASE_URL`, an argument other than exactly `--dry-run` or `--direction` with `both`, `to-baguio` or `from-baguio` (abbreviations and database URLs are refused), or `pip install` failed |
| `3` | no code: the first fetch from GitHub failed |
| `75` | skipped: another run holds the lock |

- **New database password:** edit the env file again (step 1). A wrong password fails late, after the full 5-minute fetch, with `END rc=1 … FAILED`; that's slow, not hung.
- **Pause:** comment out the line with `crontab -e`.
- **Known limit:** everything runs as root, including the fetch and `pip install` of code from GitHub. That's acceptable on a personal VPS where only the owner pushes to `main`; a dedicated system user is post-trip hardening.

## 5. API
```bash
cd api
uvicorn app.main:app --reload --env-file ../.env   # http://localhost:8000/docs
```

Endpoints: `GET /health`, `GET /terminals`, `GET /trips?origin_city=Metro Manila&destination_city=Baguio&date=2026-11-06`, `GET /spots`, `GET /last-mile?terminal=vl-baguio` (or `?spot=<slug>`), `GET /premade-itineraries` (404 when `PREMADE_ITINERARIES=false`), `GET /itineraries/{share_slug}` (one saved plan by its share link), `POST /plan` (live AI planner; 404 unless `PLANNER_LIVE=true`, see below).

Tests run against a throwaway Postgres: `cd api && TEST_DATABASE_URL=postgresql://... python -m pytest` (use `python -m`: a bare `pytest` can't import `app`). Without `TEST_DATABASE_URL` the run is skipped and exits non-zero.

The API is deployed on Railway: see section 8. `api/Procfile` is the start command for local runs and other hosts; on Railway, `api/railway.json` overrides it.

### Live planner (`POST /plan`)
- The body is `{"date", "return_date", "party": [{"type", "name"?}], "budget_php"?, "vibe"}`.
- It returns `201 {"share_slug", "model", "attempts", "plan"}`, where `plan` is the CLAUDE.md planner shape, saved to `itineraries`.
- The model sees only DB rows for the dates. Passenger names are stored with the plan but never sent to the model. Every answer is checked by the plan validator (TG-24), and an invalid one is retried with the errors fed back.
- Input limits (422, no model call):
  - `vibe` is 1 to 60 letters, digits, spaces and `, . ' & ! ? -`
  - 1 to 10 passengers
  - `budget_php` is 500 to 200000
  - `date` is from today (Manila) to a year ahead
  - `return_date` is up to 6 days after `date`
- Errors are `{"detail": {"code", "message"}}`:
  - `rate_limited` 429, with `Retry-After` and `retry_after_s`
  - `no_data` 422
  - `no_valid_plan` and `refused` 502
  - `llm_unavailable`, `daily_cap` and `not_configured` 503
  - `deadline` 504
- Railway env:

| Var | Default | Notes |
|---|---|---|
| `PLANNER_LIVE` | `false` | Feature flag (section 7); off gives 404 |
| `LLM_PROVIDER` | `anthropic` | `anthropic` or `openrouter` |
| `LLM_API_KEY` | (empty) | Required when the planner is on; Railway only, never committed |
| `LLM_MODEL` / `LLM_FALLBACK_MODEL` | `claude-haiku-5-5` / `claude-sonnet-5-5` (OpenRouter: `anthropic/claude-haiku-5.5` / `anthropic/claude-sonnet-5.5`) | Empty fallback means no fallback on a refusal |
| `LLM_EFFORT` | `low` | `low`, `medium`, `high`, `xhigh`, `max` |
| `LLM_MAX_TOKENS` | `8000` | Includes thinking; capped at 16000; doubled once per cut-off reply |
| `LLM_TIMEOUT_SECONDS` | `40` | Per model call |
| `PLANNER_MAX_ATTEMPTS` | `3` | Model calls per request, refusals included |
| `PLANNER_DEADLINE_SECONDS` | `100` | Whole request |
| `PLANNER_DAILY_SPEND_CAP_USD` | `1.00` | Estimated from token counts; resets at Manila midnight |
| `PLANNER_RATE_LIMIT_PER_HOUR` | `10` | Per client IP |

- A bad number falls back to its default with a warning. That warning names the variable, never the value.
- **Limits are in memory.** The rate limit and spend cap reset on every restart or redeploy, and would be per-instance with more than one instance.
  - The cap is checked before each model call, so it can overshoot by up to one call per request in flight.
  - Keep a monthly spend limit at the provider as the backstop.
- **Client IP.** It's the last `X-Forwarded-For` entry (the one Railway's edge writes), else the peer address. Logs show only an 8-character hash of it, salted per process so it can't be reversed.

### Logging
- Everything goes to stdout as `<time> <LEVEL> <logger> <message>`. Timestamps are the server clock, which is UTC on Railway.
- `LOG_LEVEL` is `DEBUG`, `INFO` (default), `WARNING`, `ERROR` or `CRITICAL`, in any case. A bad value logs a warning and uses INFO.
- One `request method=... path=... status=... duration_ms=...` line per request (no query string, headers or body). Uvicorn's own access log is turned off on purpose, so there is one line, not two.
- An unhandled error logs a stack trace at ERROR and returns a generic `500 {"detail": "Internal server error"}`.
- Secrets are masked as `***`: the `DATABASE_URL` value and its password, values of `*KEY*`, `*SECRET*`, `*TOKEN*` and `*PASSWORD*` vars (8+ characters), and any `scheme://user:password@` or `password=` text.

## 6. Web
```bash
cd web
cp .env.example .env.local           # set NEXT_PUBLIC_API_URL
npm install
npm run dev                          # http://localhost:3000
```

Checks (same as CI):
```bash
npx next typegen && npx tsc --noEmit   # a fresh checkout needs typegen first, or tsc fails on LayoutProps
npm run lint
npm test                               # node:test, Node 22.18+
npm run build
```
`npm test` gives each test 60 s (`--test-timeout=60000`): a hung test fails by name instead of hanging forever. It doesn't use `--test-force-exit`, which could end the run before every test had registered, so tests went missing while the run still passed. A timer the code under test leaves running can still keep the run alive after its test fails (in CI, until the job's timeout), so when code starts a timer, assert it's cleared (`mock.timers`, as T21-N9 does).

### Offline and install (TG-27)
The service worker (`web/public/sw.js`, hand-written) registers only in a production build (`npm run build && npm start`), never under `next dev`. It keeps the app shell, trip searches, last-mile routes, the ready-made trip list and the `/plan` page on the phone, and shows a yellow banner with the saved time when it serves them from there. Bump `SW_VERSION` in `sw.js` on every change to it; open tabs then show "A new version of Tara Gala is ready." with a Reload button.

Installing, for testers:
- Android: Chrome menu ⋮ → Install app (or Add to Home screen).
- iPhone: Safari → Share → Add to Home Screen. On iPhone, install it and open your saved itinerary at least once before the trip. Safari may clear a site's saved data after about a week without use, and the installed app is the reliable way to keep it.
- Open the app once online (search your dates, open the Baguio page) before going somewhere without signal.
- Open each ready-made trip you might use once while online. The list is saved, but a trip's own page is saved only once you've opened it.

Before the trip (Nov 6), after the last deploy, on each tester's phone:
1. Open the app online.
2. Tap **Reload** on the "A new version of Tara Gala is ready." prompt, or close and reopen the app. Until then the old worker doesn't save the list.
3. Open `/plan` (Plan a Baguio trip) and load the ready-made trip list once.
4. Open every ready-made trip you might use, once each.

Don't set `NEXT_PUBLIC_SERVICE_WORKER=false` (the kill switch) during the trip: it unregisters the worker and deletes everything it saved.

Offline end-to-end check (TG-27 Part B): `web/scripts/offline-e2e.mjs` runs the four steps above in a fresh headless Chrome profile, takes the page and the service worker offline, then reloads a saved trip and `/plan`. It checks the overworld map, its sprites, the bus sheet (Checked and the confirm note), the "Offline · saved" banner, no sideways scroll at 380px, and installability (manifest and worker). It has no dependencies: it drives Chrome over the DevTools protocol with Node's built-in WebSocket, using `$CHROME_BIN` or Playwright's cached `chrome-headless-shell`. It loads pages and opens a sheet, and it submits `/plan` only when the button reads "Tara, show trip ideas" (ready-made mode), so it never sends `POST /plan`: against a site with the live planner on it stops with `FAIL /plan is in live-planner mode…`. That makes it safe to run against the deployed site. Use a CDP `--port` nobody else is using (builder N: `9000 + N*10`); it refuses a port that's already taken, and it stops only its own Chrome, Ctrl+C included.
```bash
cd web
npm run build && npx next start -p 3040     # a production build (the worker never registers under next dev), with the API running
node scripts/offline-e2e.mjs --origin http://localhost:3040 [--slug premade-food-trip] [--port 9040] [--out <screenshot dir>]
node scripts/offline-e2e.mjs --origin https://<web domain>   # or the deployed site
```
It exits 1 on any `FAIL` line. Chrome's offline emulation leaves `navigator.onLine` true in a page loaded after going offline (a phone in airplane mode reports false), so that first banner reads "Can't reach the server · saved …"; the script then fires the browser's offline event and expects "Offline · saved".

## 7. Feature flags
Each flag is an environment variable on both sides: the API reads it from `os.environ` (`api/app/flags.py`), the web app from a `NEXT_PUBLIC_` variable (`web/src/lib/flags.ts`).

| Flag | API (Railway `api` service) | Web (Railway `web` service) | Default | Turns on |
|---|---|---|---|---|
| Live AI planner | `PLANNER_LIVE` | `NEXT_PUBLIC_PLANNER_LIVE` | `false` | TG-25 live planner |
| Pre-made itineraries | `PREMADE_ITINERARIES` | `NEXT_PUBLIC_PREMADE_ITINERARIES` | `true` | TG-24 pre-made itineraries |
| Real-map toggle | `REAL_MAP` | `NEXT_PUBLIC_REAL_MAP` | `false` | TG-26 real map (cut) |
| Plan chatbot | `CHATBOT_LIVE` | `NEXT_PUBLIC_CHATBOT_LIVE` | `false` | TG-61 PR 2: the chatbot that proposes plan edits (`POST /sessions/{slug}/plan/chat`, 503 `chat_off` when off). Needs `PLAN_EDITING` and `LLM_API_KEY`. Its own `CHAT_DAILY_SPEND_CAP_USD` (1.00), `CHAT_RATE_LIMIT_PER_HOUR` per trip (20), `CHAT_IP_RATE_LIMIT_PER_HOUR` (60), `CHAT_MAX_TOKENS` (1000) and `CHAT_MAX_ATTEMPTS` (3). `PLANNER_LIVE` stays off |
| Chat on every city | `CHAT_ALL_CITIES` | `NEXT_PUBLIC_CHAT_ALL_CITIES` | `false` | The plan chatbot on a plan for any city we serve (`plan_validation.CITIES`: Baguio, Sagada), not only Baguio. The chat then gets that city's spots, its centre for distances when the lodging has no pin, the buses to and from it, and the city's name in its prompt; a spot from another town is an `unknown_id`. Off, a non-Baguio plan has no chat entry and the API answers 422 `chat_not_here` (TG-67). Baguio's chat is the same either way. Needs `CHATBOT_LIVE`. Turn on the API first; on a rollback, the web first |
| Plan editing | `PLAN_EDITING` | `NEXT_PUBLIC_PLAN_EDITING` | `false` | TG-61 editing a trip's plan: the edit, undo, suggest and place routes (404 when off) and the trip page's edit controls. Turn on the API first |
| Wallet split modes | `WALLET_SPLITS` | `NEXT_PUBLIC_WALLET_SPLITS` | `false` | TG-66 split by percent, shares, items and equal plus extras; editing an expense; categories. Off, the API still takes an `Equally` or `Amounts` add (category dropped) and refuses the rest with 404 `feature_off`, and the web sends today's add body. Turn on the API first; on a rollback, the web first |
| Wallet several payers | `WALLET_MULTI_PAYER` | `NEXT_PUBLIC_WALLET_MULTI_PAYER` | `false` | TG-66 several payers on one expense. Ships last, after a week of the split modes with the owner's yes. Off, a body with payers, or an edit of an expense that has them, is 404 `feature_off`; it can still be deleted |
| Wallet activity and comments | `WALLET_ACTIVITY` | `NEXT_PUBLIC_WALLET_ACTIVITY` | `false` | TG-66 the wallet's activity list and comments on an expense (404 `feature_off` when off). Every wallet write records its activity row and moves `rev` either way |
| Budget vs actual | `BUDGET_LINES` | `NEXT_PUBLIC_BUDGET_LINES` | `false` | TG-62 an expense's budget line (the wallet's "Which budget line?" row) and the trip page's Budget panel (`GET /sessions/{slug}/budget`, 404 `feature_off` when off). Off, an add drops a sent `budget_key` to null, an edit keeps the stored line, and `WalletOut.budget` is null. Turn on after `WALLET_SPLITS`, the API first; on a rollback, the web first. Stored lines stay either way |
| Recap link | `RECAP_LINKS` | `NEXT_PUBLIC_RECAP_LINKS` | `false` | TG-64 the read-only recap link: `PUT`/`DELETE /sessions/{slug}/recap` and the public `/recaps/{slug}` reads (one 404 `recap_not_found` when off), the trip page's `Trip recap` box and the `/r/{slug}` page. Turn on the API first; on a rollback, the web first. Turned off, links that were on stop answering, and come back unchanged when it's on again |
| Offline expenses | - | `NEXT_PUBLIC_OFFLINE_EXPENSES` | `false` | TG-70 Add expense with no signal: the expense waits in this browser's outbox ("Waiting for signal") and sends itself, with its own id, once there's signal while Tara Gala is open. Needs `NEXT_PUBLIC_WALLET_SPLITS` (v2 bodies only) and the API's TG-70 `id` on the add (O1) on Railway first. Off, the add is today's, byte for byte; a queued expense from before still sends. Web only |
| Next up card | - | `NEXT_PUBLIC_NEXT_UP` | `false` | TG-69 the trip page's Next up card (the day before and during the trip), the Who's coming fold and Show the driver. Web only, no API change; it reads the saved trip and plan, so it works offline. Off, the trip page is today's |
| Around tab | - | `NEXT_PUBLIC_AROUND_TAB` | `false` | TG-71/72 the Baguio tab becomes Around: /around lists the cities we've checked, /around/baguio and /around/sagada are each city's Getting around page, /baguio redirects to /around/baguio, and the title screen, /buses hero and site description stop saying only Manila to Baguio. Web only. Off, today's Baguio tab and words |
| Ambagan tab | - | `NEXT_PUBLIC_AMBAGAN_TAB` | `false` | TG-72 the shared wallets get their own last tab, Ambagan (/wallet and /w/…), with its own words; the title screen gets an Ambagan item; My tickets stays under Trip. Web only. Off, the wallets sit under Trip as today |
| Going to picker | - | `NEXT_PUBLIC_GOING_TO` | `false` | TG-71 a `Going to` city picker (the Around cities: Baguio, Sagada) on /buses, above the search: the route line, swap button and empty line follow the city, and the date and direction stay. On /plan it filters the ready-made trips by their city and the length hint says `3 days in <city>`; with the live planner on, the picker is hidden and the plan stays Baguio. Uses the API's existing `GET /trips?destination_city=`. Web only. Off, /buses and /plan are today's |
| Kaloy mascot | - | `NEXT_PUBLIC_KALOY` | `false` | TG-75 Kaloy, a pixel chibi carabao in a salakot, is the chatbot's face: the chat says "Ask Kaloy" and "Kaloy" instead of "Ask the chatbot" and "Chatbot", greets in Filipino or English by the phone's language (display only, never stored or sent), and shows his poses (talk, think, happy); the chat buttons show his face; he walks behind the trio on the title screen; sad Kaloy sits by the /buses no-trips box and the trip and wallet load errors, idle Kaloy by the empty ready-made trips and wallet lists. Web only, no API change. `public/offline.html` is static and stays as it is. Off, every page is today's |
| Game-style chat | - | `NEXT_PUBLIC_CHAT_GAME_UI` | `false` | TG-75 the Ask Kaloy chat looks like the game instead of a form: Kaloy's lines in pixel speech bubbles with a tail to his sprite (sad by a limit, no-signal or no-fit box), your messages in yellow bubbles on the right, the proposed change and Apply / Not this inside his bubble, a one-row text entry with Send, and a shorter privacy line (kept on this phone, sent to an AI service). Same sends, Apply, Clear this chat and stored log. Needs `NEXT_PUBLIC_KALOY` (and the chat's own flags). Web only. Off, the chat is today's |
| Floating Ask Kaloy | - | `NEXT_PUBLIC_KALOY_FAB` | `false` | TG-75 a floating "Ask Kaloy" button with his face at the trip page's bottom-right (above the phones' tab bar, in the corner from md). It opens the same chat with no need to tap Edit the plan, stays with no signal (the chat says it needs signal), and hides while the chat is open; the page ends with room for it. With it on, the plain Ask Kaloy in each World goes; the place and stop ones stay. Shown only when the trip's plan has a chat (`NEXT_PUBLIC_CHATBOT_LIVE`, `NEXT_PUBLIC_PLAN_EDITING`, and `NEXT_PUBLIC_CHAT_ALL_CITIES` for Sagada). Needs `NEXT_PUBLIC_KALOY`. Web only. Off, the trip page is today's |
| Ask Kaloy on the home page | - | `NEXT_PUBLIC_KALOY_FAB_HOME` | `false` | TG-75 the same floating Ask Kaloy on the home page, when this phone has opened a trip: it opens the last trip opened, with the chat open (a one-time note in the tab's sessionStorage). No trip on this phone, no button. Needs `NEXT_PUBLIC_KALOY_FAB`. Web only. Off, the home page is today's |
| Kaloy's city words and 12-hour times | - | `NEXT_PUBLIC_KALOY_TIDY` | `false` | TG-75 the chat's how-to example names the plan's own city (Baguio: Burnham Park; Sagada: "add lemon pie after Echo Valley"; other cities: no place named), and Kaloy's replies and change lines read 24-hour times as the trip card does ("22:30" reads "10:30 PM"). New replies only; a chat already on the phone stays as it was. Web only. Off, the chat is today's |
| Trip tabs and sheets | - | `NEXT_PUBLIC_TRIP_TABS` | `false` | Owner 2026-12-17: the trip page as four tabs (Map, Tickets, Money, Trip) in a bar that sticks to the top, the tab in the address (`#money`), and every form (name and dates, Who's coming, add or change the plan, the wallet, the hotel, Delete) in a sheet: from the bottom on a phone, in the middle from md. A trip with no plan opens on Trip. Web only. Off, the page is today's one long page |
| Moving map | - | `NEXT_PUBLIC_MAP_MOTION` | `false` | The level map moves (owner, 2026-12-17): one chibi per person in the plan's party (up to 4, then "+N") bounces on its level, walks the road to the new level when someone ticks one, the bus drives into START when a Day opens, animals, pines and the terraces sway or shimmer, and changing Day slides the map sideways. A phone with reduce motion on sees it still. Transform and opacity only. Web only. Off, the map is today's |
| Overworld map | - | `NEXT_PUBLIC_OVERWORLD_MAP` | `true` | TG-22 map on the share page `/i/[slug]`. Web only. Setting `false` shows TG-23's list view instead (the same facts), the escape hatch if the map misbehaves on a phone |
| Offline service worker | - | `NEXT_PUBLIC_SERVICE_WORKER` | `true` | TG-27 offline caching. Web only. Setting `false` is the kill switch: on the next online load each phone unregisters the worker and deletes its `tg-*` caches, **saved trips and itineraries included** |

Values are trimmed and case-insensitive. `1`, `true`, `yes`, `on` mean on; `0`, `false`, `no`, `off` mean off. Unset or empty uses the default. Anything else also uses the default: the API logs a warning naming the variable, the web app falls back silently.

- Set both sides together (e.g. `PLANNER_LIVE` on the Railway `api` service and `NEXT_PUBLIC_PLANNER_LIVE` on the Vercel `tara-gala-ph` project). The API value decides server behaviour; the web value decides what the UI shows.
- The API reads flags once per process and logs them at startup, so changing a flag on Railway takes effect when the API restarts (Railway redeploys on a variable change).
- Web flags are baked in at `next build`: change the variable on the Vercel project, then deploy web again (section 8). Redeploying an existing build reuses the old value.

Tests: the API flag tests run with the normal pytest command (section 5). The web tests run with `cd web && npm test`, which uses Node's built-in `node --test` and needs Node 22.18 or later for TypeScript type stripping. CI runs them as they are (section 9).

## 8. Deploy (Railway API, Vercel web)
- **Supabase:** the Postgres database (free tier, region `ap-northeast-2`). It moved from Railway Postgres on 2026-11-01; the Railway database is deleted. Free projects pause after a week with no traffic: un-pause from the dashboard.
- **Railway** (one project, `production` environment): `api` (FastAPI), on its Railway-provided domain, port 8080.
- **Vercel:** `web` (Next.js), the owner's personal account, project `tara-gala-ph`, on its `vercel.app` domain. It moved from Railway on 2026-10-29.

- **Build config in the repo:**
  - `api/railway.json` (Railpack builder, start command bound to `0.0.0.0:8080`, health check on `/health`) and `api/.python-version` (3.12). `/health` runs `select 1`, so a deploy that can't reach the database fails its health check, and the previous deployment keeps serving.
  - Vercel builds `web/` as a standard Next.js project (`web/.node-version` 24). `web/railway.json` is kept only as a fallback, in case web ever goes back to Railway.
- **Variables live only on the hosts, never in the repo:**
  - `api` (Railway): `DATABASE_URL` (Supabase's session pooler URI: IPv4, which Railway needs; the direct `db.<ref>.supabase.co` host is IPv6 only), `PORT`, `ALLOWED_ORIGINS` (the web origin; it's comma-separated, so another origin can be added), `LOG_LEVEL`, `PLANNER_LIVE`, `PREMADE_ITINERARIES`, `REAL_MAP`, and `RAILPACK_DEPLOY_APT_PACKAGES` (`tzdata`, for `Asia/Manila`).
  - `web` (Vercel, production): `NEXT_PUBLIC_API_URL` (the api origin), `NEXT_PUBLIC_PLANNER_LIVE`, `NEXT_PUBLIC_PREMADE_ITINERARIES`, `NEXT_PUBLIC_REAL_MAP`, `NEXT_PUBLIC_SERVICE_WORKER`, `NEXT_PUBLIC_OVERWORLD_MAP` and `NEXT_TELEMETRY_DISABLED`. `NEXT_PUBLIC_*` values are inlined at build time, so deploy again after any change.
  - No LLM key and no Supabase variables.
- From the VPS, the schema, the migrations, and the scraper and loader runs (sections 1, 3 and 4) use the same Supabase database, through the `DATABASE_URL` in the git-ignored `.env`.
- **Redeploy after a merge to `main`:**
  1. Export a clean copy of `main` (`git archive`).
  2. Apply `supabase/schema.sql` if it's new, and every file in `supabase/migrations/` (safe to rerun). Run the loaders if `data/` changed.
  3. `railway up <export>/api --path-as-root`.
  4. Deploy `web/` from the same export to Vercel production (`vercel deploy --prod`, with the personal account's config; the ops notes have a script).
  5. Smoke test: `/health`, `/terminals`, `/trips` for both directions, CORS from the web origin, the pages at 380px, and `web/scripts/offline-e2e.mjs --origin https://<web domain>`.
- The project and service IDs, the hostnames, the exact commands and the rollback steps are in the ops notes, outside the repo. Changing the web host changes the origin: update `ALLOWED_ORIGINS`, and note that phones lose their saved offline data.

## 9. CI
GitHub Actions (`.github/workflows/ci.yml`, workflow `CI`) runs on every pull request and every push to `main`. It has two jobs:
- **web:** Node 24, in `web/`: `npm ci`, `npx next typegen`, `npx tsc --noEmit`, `npm run lint`, `npm test`, `npm run build`.
- **api:** Python 3.12 with a `postgres:16` service container, in `api/`: `pip install -r requirements.txt`, then `python -m pytest -q -rs` with `TEST_DATABASE_URL` pointed at the container.

npm and pip are cached. A new push to a pull request cancels that PR's older run. Runs on `main` are never cancelled.

CI uses no secrets: the token is read-only, and no `LLM_API_KEY` or `DATABASE_URL` is set. The Postgres password in `ci.yml` belongs to the throwaway service container. CI doesn't deploy either: deploys are manual (`railway up` for the api, `vercel deploy --prod` for web; section 8).

Reading a failure: the red step's name says which check failed (tsc, lint, `npm test`, build or pytest), and the same command runs locally (sections 5 and 6). For `api` failures, the Postgres service log is in the job's "Stop containers" step. `-rs` prints the reason for any skipped test.

### Branch protection (not switched on yet; owner decision)
It needs one finished CI run first, so the `web` and `api` check names exist. Don't rename the jobs without updating this section. With a repo-admin token:
```bash
gh api -X PUT repos/JakeCob/tara-gala/branches/main/protection --input - <<'JSON'
{
  "required_status_checks": { "strict": false, "contexts": ["web", "api"] },
  "enforce_admins": true,
  "required_pull_request_reviews": null,
  "restrictions": null
}
JSON
```
- Check: `gh api repos/JakeCob/tara-gala/branches/main/protection --jq '.required_status_checks.contexts, .enforce_admins.enabled'`
- Undo: `gh api -X DELETE repos/JakeCob/tara-gala/branches/main/protection`
- Emergency bypass that keeps the checks: `gh api -X DELETE repos/JakeCob/tara-gala/branches/main/protection/enforce_admins`, merge, then put it back with `gh api -X POST repos/JakeCob/tara-gala/branches/main/protection/enforce_admins`.

Or click through: repo **Settings** → **Branches** → **Add classic branch protection rule**, with branch name pattern `main`. Tick **Require status checks to pass before merging** and add `web` and `api`. Leave **Require branches to be up to date** off. Tick **Do not allow bypassing the above settings**, then click **Create**.

Why these values:
- **`enforce_admins: true`:** every merge here uses an admin token, so without it a red check could be merged anyway.
- **`strict: false`:** PRs are rebased before merge already, so forcing up-to-date branches would only add re-runs.
- **No required reviews:** reviews happen outside GitHub.
- **Rulesets:** if this moves to a ruleset later, the same names go under `required_status_checks[].context`.
