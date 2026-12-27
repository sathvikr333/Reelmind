# ReelMind

A film diary and discovery site: search any film, keep a watchlist, log what you watch, rate and review, and see your viewing stats. Built from scratch with **FastAPI + PostgreSQL** on the backend and **React + TypeScript** on the frontend.

![Home page](docs/screenshots/home.jpg)

| Film page | Search | Public profile and diary |
| --- | --- | --- |
| ![Film page](docs/screenshots/film.jpg) | ![Search results](docs/screenshots/search.jpg) | ![Profile](docs/screenshots/profile.jpg) |

| Analytics | On a phone |
| --- | --- |
| ![Analytics](docs/screenshots/analytics.jpg) | <img src="docs/screenshots/film-mobile.jpg" alt="Film page on a phone" width="260"> |

## Features

- **Every film on TMDB is searchable.** Search covers titles, directors and cast. A query the database hasn't seen falls back to TMDB, and the results are saved, so the catalogue grows as people search.
- **Accounts:** sign up, log in, stay signed in for 30 days, and log out.
- **Watchlist:** saved on the server once you're signed in. A guest's list is kept in the browser and merged into the account on sign-in.
- **Ratings (1–10), reviews, and like/dislike** on every film. Each film page shows a live rating histogram.
- **Diary:** log the date you watched a film. Logging a film again counts as a rewatch.
- **Public profiles** at `/u/<username>`, showing the diary timeline, reviews and counts.
- **Analytics:**
  - films watched, hours watched and rewatches
  - favourite genres and rating spread
  - a by-month chart, which can be filtered by year.
- **Responsive design** down to 320 px. Motion respects the visitor's "reduce motion" setting.

## Tech stack

| | |
| --- | --- |
| Backend | Python 3.11, FastAPI, SQLAlchemy 2.0, Alembic, Pydantic, httpx |
| Database | PostgreSQL 17 (`pg_trgm` for fuzzy title search) |
| Auth | Argon2id password hashing, JWT access tokens, rotating refresh tokens in an httpOnly cookie |
| Frontend | React 19, TypeScript, Vite, React Router, Motion. Plain CSS with design tokens. |
| Quality | pytest (90 tests against a real Postgres), Ruff, oxlint, GitHub Actions CI |
| Deploy | Vercel (website), Render (API), Neon (Postgres), UptimeRobot (keep-alive and alerts) |

## Design notes

These are some of the choices made so the site keeps working under real traffic.

- **The database enforces the rules.** It does this with:
  - UNIQUE and CHECK constraints
  - foreign keys with cascades
  - a case-insensitive unique index on usernames.

  A bug in the API can't store a rating of 11, a second rating by the same user, or a duplicate username.
- **Counters are maintained by Postgres triggers.** Each film stores its rating count and sum, plus its review, like and dislike counts. Triggers update them in the same transaction as each write, so a film page never has to count rows. Deleting a user updates them as well, through the cascades.
- **Writes are idempotent upserts.** Setting a rating, saving to the watchlist or reacting uses `INSERT … ON CONFLICT DO UPDATE`. A double click or a retried request can't create duplicates.
- **Lists use keyset pagination.** Reviews, diaries and profile reviews page by `(created_at, id)` with an opaque cursor. A deep page stays as fast as the first one, and the cursor is backed by an index.
- **Login protection:**
  - Failed logins are rate limited per email+IP, per email and per IP.
  - Sign-ups are limited per IP.
  - The counters live in Postgres, so every API process shares them.
  - An unknown email and a wrong password take the same time and return the same message, which stops anyone from discovering which emails have accounts.
- **Tokens are never stored where page scripts can read them:**
  - The access token lives only in memory and lasts 15 minutes.
  - The refresh token is an httpOnly, SameSite cookie. The server stores only its SHA-256 hash and replaces it on every use.
  - Reusing an old refresh token signs that user out on every device.
- **Analytics are computed in SQL**, in one query per section, so nothing is loaded into Python just to count it.
- **Tests run the real migrations.** Each test runs inside a transaction that is rolled back afterwards. TMDB is faked, so tests never call it.

More detail: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/schema-draft.md](docs/schema-draft.md), [docs/ROADMAP.md](docs/ROADMAP.md).

## Project layout

```
backend/
  app/            FastAPI app: config, models, schemas, routers/, auth, rate limits, stats
  migrations/     Alembic migrations (the source of truth for the schema)
  scripts/        seed_tmdb.py: loads popular films from TMDB
  tests/          pytest suite (uses its own reelmind_test database)
frontend/
  src/api/        the only code that talks to the API
  src/pages/      one component per route
  src/components/ UI components, each with its own CSS file
render.yaml       Render blueprint (the API; the database is on Neon)
frontend/vercel.json  Vercel config (/api proxy, SPA routing, security headers)
```

## Run it locally

You need:
- Python 3.11+
- Node 20.19+ or 22+
- PostgreSQL 17
- optionally, a free [TMDB](https://www.themoviedb.org/settings/api) "API Read Access Token".

**1. Database.** Create an empty database called `reelmind`.

**2. Backend.** Run these from `backend/`. The commands are for PowerShell; on macOS or Linux use `source .venv/bin/activate`.

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements-dev.txt      # app + pytest + ruff
copy .env.example .env                   # then fill in DATABASE_URL and JWT_SECRET
alembic upgrade head                     # create the tables
python -m scripts.seed_tmdb --pages 5    # optional: load ~100 popular films (needs TMDB_READ_TOKEN)
uvicorn app.main:app --reload            # http://localhost:8000, API docs at /docs
```

**3. Frontend.** Run these from `frontend/`:

```powershell
npm install
npm run dev                              # http://localhost:5173
```

Open `http://localhost:5173`. Use `localhost`, not `127.0.0.1`, because the API allows that origin only.

**Checks:**

```powershell
# backend/
python -m pytest          # creates and uses a separate reelmind_test database
ruff check . ; ruff format --check .
# frontend/
npm run lint ; npm run build
```

## Deploy (Vercel + Render + Neon + UptimeRobot)

All four services have free plans, and none needs a card.

```
Browser ──► https://reelmind.vercel.app           website (Vercel)
        └─► https://reelmind.vercel.app/api/...   Vercel forwards to ──► API (Render) ──► Postgres (Neon)
UptimeRobot ──► API /ping every 5 minutes, so the free API never falls asleep
```

| Part | Service | Why |
| --- | --- | --- |
| Website | Vercel | Free, fast everywhere, redeploys on every push. `vercel.json` forwards `/api/*` to the API. |
| API | Render | Runs Python natively from `render.yaml`; migrations run before each start. Deploys only after CI passes. |
| Database | Neon | Free Postgres that doesn't expire (Render's free database is deleted after 30 days). |
| Keep-alive and alerts | UptimeRobot | Calls `/ping` every 5 minutes, so the API never sleeps, and emails you if it goes down. |

**Why the `/api` forwarding:** the browser only ever talks to the website's own address. The login cookie is therefore a normal first-party cookie, `SameSite=Lax` keeps protecting it, and no cross-site cookie setup is needed.

**Why `/ping` and not `/health`:** `/health` runs a database query. Neon pauses after 5 idle minutes, and its free plan has a monthly compute allowance. A check every 5 minutes against `/health` would keep the database awake around the clock and use that allowance up. `/ping` only proves the API is running, so the database sleeps whenever nobody is using the site. It wakes in under a second when someone does.

### 1. Neon: the database
Everything in this step happens on the Neon website. No tools to install.

1. Sign up at [neon.com](https://neon.com) and create a project:
   - **Region:** AWS Asia Pacific (Singapore), `aws-ap-southeast-1`, the same region as the API.
   - **Postgres version:** 17 or 18. Both work. CI tests on 17, and nothing in the app depends on the difference.
   - If Neon offers extras (Auth, Object Storage, AI Gateway, Functions, Realtime), skip them all. ReelMind has its own login, takes its images from TMDB, and runs its API on Render.
2. Open the project, click **Connect**, turn **Connection pooling off**, and copy the connection string. It looks like `postgresql://neondb_owner:...@ep-xxxx.ap-southeast-1.aws.neon.tech/neondb?sslmode=require...`.
   - **Check that it's the direct string:** the host must **not** contain `-pooler`, e.g. `ep-xxxx.ap-southeast-1...`, not `ep-xxxx-pooler.ap-southeast-1...`. Migrations need a direct connection, and the API keeps its own small pool.
   - The API accepts the string as it is; `config.py` switches it to the psycopg driver.
   - Treat it like a password: paste it only into Render (step 2), never into the repo or a chat.

> [!NOTE]
> Neon also has a command-line tool (`neon`), a guided setup prompt, and a plugin for AI coding agents. **None of them is needed to deploy ReelMind:** the connection string from the website is all Render needs. Avoid `neon link` for this: the `DATABASE_URL` it saves to a local `.env` may be the pooled string, and this setup needs the direct one.

### 2. Render: the API
1. In the Render dashboard, choose **New → Blueprint** and pick this repo. It reads `render.yaml` and creates `reelmind-api`.
2. When asked for values, paste:
   - `DATABASE_URL`: the Neon **direct** connection string from step 1 (no `-pooler` in the host).
   - `TMDB_READ_TOKEN`: your TMDB read token.
   - `CORS_ORIGINS`: the website address you plan to use, e.g. `https://reelmind.vercel.app`. (Browsers reach the API through the `/api` forwarding, so this mainly matters for testing; it can be changed later.)

   Render generates `JWT_SECRET` itself.
3. Wait for the first deploy. It installs the dependencies, runs `alembic upgrade head` on Neon (creating every table), then starts the API.
4. Check it:
   - `https://reelmind-api-XXXX.onrender.com/ping` should return `{"status":"ok"}`.
   - `/health` should return `{"status":"ok","database":"connected"}`.
5. Optional: load films from your own computer. Run this from `backend/`:

   ```powershell
   $env:DATABASE_URL = "<Neon connection string>"; python -m scripts.seed_tmdb --pages 5
   ```

   Search also adds films on its own as people search.

From now on, a push to `main` redeploys the API **only after the GitHub Actions checks pass** (`autoDeployTrigger: checksPass`).

### 3. Vercel: the website
1. In `frontend/vercel.json`, replace `REPLACE-WITH-YOUR-API.onrender.com` with your Render API's host. Commit and push.
2. In Vercel, choose **Add New → Project** and pick the repo:
   - **Root Directory:** `frontend`. The Vite preset is detected automatically.
   - **Environment variable:** `VITE_API_URL=/api`.
3. Deploy. If the address Vercel gives you differs from the one you put in `CORS_ORIGINS`, update it in Render's **Environment** tab.

### 4. UptimeRobot: keep-alive and alerts
1. Sign up at [uptimerobot.com](https://uptimerobot.com) (free plan).
2. Add a monitor:
   - **Type:** HTTP(s).
   - **URL:** `https://reelmind-api-XXXX.onrender.com/ping`.
   - **Interval:** 5 minutes.
   - **Alert contact:** your email.

   Use the Render address directly, not the Vercel `/api` one, so the monitor only touches the API.
3. Don't add a 5-minute monitor on `/health`, for the reason above. The database is still checked on every deploy, because the migrations must reach it before the API starts.

### 5. Check everything
On the website:
1. Sign up, reload the page, and confirm you're still signed in.
2. Log a film, and check that it appears on your profile and in Analytics.
3. Leave the site alone for 20 minutes, then open it again: it should load at once.

### Good to know
- **Free plan limits:** Render's free plan includes about 750 hours a month, enough for one service running all month. Neon's free plan includes 100 compute-hours per project per month and pauses after 5 idle minutes. Check each provider's current terms; free plans change.
- **The keep-alive is a workaround:** Render's free plan is meant to sleep. If Render changes its rules, the API may sleep again, and the first visit would then take about a minute.
- **Vercel deploys every push,** even if CI fails. The CI frontend job runs the same build, so a broken frontend shows up as a red check on GitHub.
- **Docker:** `backend/Dockerfile` is there for hosts that run containers (Cloud Run, Fly.io, a VPS). This setup doesn't use it.
- **Trying the `/api` forwarding locally:**
  - set `VITE_API_URL=/api` in `frontend/.env.local`
  - set `COOKIE_PATH=/api/auth` in `backend/.env`
  - restart both. `vite.config.ts` has the same forwarding as `vercel.json`.

## Data

Film data and images come from [TMDB](https://www.themoviedb.org/). This product uses the TMDB API but is not endorsed or certified by TMDB.
