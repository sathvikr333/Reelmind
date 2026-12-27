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
| Deploy | Render (API + Postgres) and Vercel (frontend) |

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
render.yaml       Render blueprint (API + database)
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

## Deploy (Render + Vercel)

The frontend calls the API through its own site, at `https://your-app.vercel.app/api/...`, and Vercel forwards those requests to Render. For the browser, the login cookie therefore belongs to the site, so `SameSite=Lax` keeps working and the API needs no cross-site cookies.

1. **Push the repo to GitHub.** Make sure `backend/.env` is not committed; it is gitignored.
2. **Render: create the API and the database.**
   1. In the Render dashboard, choose **New → Blueprint** and pick this repo. It reads `render.yaml` and creates:
      - `reelmind-api`, a Python web service. It runs the migrations on every start, then uvicorn with proxy headers.
      - `reelmind-db`, a Postgres 17 database. Render wires its URL into `DATABASE_URL` and generates a random `JWT_SECRET`.
   2. When asked, set `TMDB_READ_TOKEN` to your token, and set `CORS_ORIGINS` to your Vercel URL, e.g. `https://your-app.vercel.app`.
   3. Wait for the deploy, then open `https://reelmind-api-XXXX.onrender.com/health`. It should return `{"status":"ok","database":"connected"}`.
   4. Optionally, load films from your own computer. Copy the database's **External Database URL** from Render, then run this from `backend/`:

      ```powershell
      $env:DATABASE_URL = "<external URL>"; python -m scripts.seed_tmdb --pages 5
      ```

      The free plan has no Shell tab. Search also adds films on its own, as people search.
3. **Vercel: create the frontend.**
   1. In `frontend/vercel.json`, replace `REPLACE-WITH-YOUR-API.onrender.com` with your Render API's host. Commit and push.
   2. In Vercel, choose **Add New → Project**, pick the repo, and set **Root Directory** to `frontend`. The Vite preset is detected automatically.
   3. Add the environment variable `VITE_API_URL=/api` and deploy.
4. **Check it.** On the Vercel URL:
   1. Sign up, reload the page, and confirm you're still signed in.
   2. Log a film and confirm it appears on your profile and in Analytics.

Things to know about the free plans:
- Render's free web service sleeps after 15 minutes without traffic, so the first request after that takes about 30 seconds.
- Render's free Postgres expires after 30 days. Upgrade it, or move the data, before then.

`backend/Dockerfile` is there for hosts that run containers, such as Fly.io, Railway or a VPS. Render doesn't need it.

To try the production-style `/api` proxy locally:
- set `VITE_API_URL=/api` in `frontend/.env.local`
- set `COOKIE_PATH=/api/auth` in `backend/.env`
- restart both. `vite.config.ts` has the same proxy as `vercel.json`.

## Data

Film data and images come from [TMDB](https://www.themoviedb.org/). This product uses the TMDB API but is not endorsed or certified by TMDB.
