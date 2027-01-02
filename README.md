# ReelMind

A film diary and discovery site: search any film, keep a watchlist, log what you watch, rate and review, share films with friends in groups, and see your viewing stats. Built from scratch with **FastAPI + PostgreSQL** on the backend and **React + TypeScript** on the frontend.

![Home page](docs/screenshots/home.jpg)

| Film page | Search | Public profile and diary |
| --- | --- | --- |
| ![Film page](docs/screenshots/film.jpg) | ![Search results](docs/screenshots/search.jpg) | ![Profile](docs/screenshots/profile.jpg) |

| Analytics | On a phone |
| --- | --- |
| ![Analytics](docs/screenshots/analytics.jpg) | <img src="docs/screenshots/film-mobile.jpg" alt="Film page on a phone" width="260"> |

## Features

- **Every film on TMDB is searchable.** Search covers titles, directors and cast. A query the database hasn't seen falls back to TMDB, and the results are saved, so the catalogue grows as people search.
- **Accounts:** sign up, log in, and stay signed in for 30 days. Change your password, see your signed-in devices and sign any of them out, or delete the account. Email verification and password reset appear once an email provider is set up.
- **Cast and actor pages:** every film shows its main actors with photo and character. Each opens a page with a biography and their complete filmography from TMDB, newest first.
- **Where to watch:** the streaming, rental and purchase services that have a film, per country (from JustWatch through TMDB).
- **Watchlist:** saved on the server once you're signed in. A guest's list is kept in the browser and merged into the account on sign-in.
- **Ratings (1–10), reviews, and like/dislike** on every film. Each film page shows a live rating histogram.
- **Diary:** log the date you watched a film. Logging a film again counts as a rewatch.
- **Profiles** at `/u/<username>`, showing the diary, ratings, reviews, watchlist and counts, with a profile picture you can crop before uploading.
- **Connections:** find members, send and accept requests, and block people.
- **Groups:** public or private, with invitations and three roles (owner, admin, member). Members recommend films, keep a shared watchlist, vote, and see each other's opinions and a feed of what's new.
- **Notifications** inside the site, each kind with its own switch.
- **Privacy settings:** choose who sees your profile, watchlist, diary, ratings, reviews and connections: everyone, your connections, or only you.
- **Two-factor sign-in** with any authenticator app, and recovery codes. Optional for each member.
- **Undo** for deleted reviews, diary entries and watchlist films.
- **Dark and light theme**, or whatever your device uses.
- **Preferences** that follow your account: reduced motion, trailer autoplay, hidden spoilers and favourite genres.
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
| Auth | Argon2id password hashing, JWT access tokens, rotating refresh tokens in an httpOnly cookie, optional TOTP |
| Files | Pillow for profile pictures, stored in any S3-compatible bucket (boto3) |
| Frontend | React 19, TypeScript, Vite, React Router, Motion. Plain CSS with design tokens. |
| Quality | pytest (about 1,200 tests against a real Postgres), Vitest + Testing Library + MSW, Ruff, oxlint, GitHub Actions CI |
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
  - Failed logins are rate limited per email+IP and per IP. Sign-ups are limited per IP.
  - When one account is attacked from many addresses, each address gets fewer tries, but the account is never locked. Otherwise anyone who knew your email could keep you out.
  - The counters live in Postgres, so every API process shares them.
  - At login, an unknown email and a wrong password take the same time and return the same message. (Sign-up does say when an email is already registered.)
  - The visitor's address never comes from `X-Forwarded-For`, which anyone can fake. See [Visitor addresses](#visitor-addresses).
  - Each password hash needs 64 MB, so only two run at once and a few wait. Beyond that the API answers "busy" instead of running out of memory.
- **Tokens are never stored where page scripts can read them:**
  - The access token lives only in memory and lasts 15 minutes.
  - The refresh token is an httpOnly, SameSite cookie. The server stores only its SHA-256 hash and replaces it on every use.
  - Reusing an old refresh token signs that user out on every device.
- **Privacy is part of the SQL.** One module (`app/privacy.py`) holds the rule for who may see what, and every list adds it to its query. Hidden rows never leave the database, so pages stay full and no route has to filter afterwards. Film averages are anonymous and still count everyone's ratings.
- **The database checks privacy a second time.** Requests run as a restricted PostgreSQL role with row-level security, so a route that forgets a check still can't show or change someone else's rows.
- **Uploaded pictures are rebuilt, not stored.** The server decodes the image and writes the pixels to a new WebP, which drops location data and anything else hidden in the file.
- **Locks are always taken in the same order** (groups, then the user, then their sessions), so two requests can't end up waiting for each other.
- **No database connection is held while waiting** for TMDB, a password hash or an upload.
- **Every request has an ID.** It's in the logs, in the `X-Request-ID` header and in error answers, so an error someone reports can be found. Logs leave out passwords, tokens and email addresses.
- **Analytics are computed in SQL**, in one query per section, so nothing is loaded into Python just to count it.
- **Tests run the real migrations.** Each test runs inside a transaction that is rolled back afterwards. TMDB is faked, so tests never call it.

More detail: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/SECURITY.md](docs/SECURITY.md), [docs/schema-draft.md](docs/schema-draft.md), [docs/ROADMAP.md](docs/ROADMAP.md).

## Project layout

```
backend/
  app/            FastAPI app: config, models, schemas, routers/, auth, privacy, rate limits, stats
  constraints.txt exact version of every package, direct or not
  migrations/     Alembic migrations (the source of truth for the schema)
  scripts/        maintenance: seed films, repair genres, back up and restore
  tests/          pytest suite (uses its own reelmind_test database)
frontend/
  src/api/        the only code that talks to the API
  src/pages/      one component per route
  src/components/ UI components, each with its own CSS file
  middleware.ts   runs on Vercel: passes the visitor's address to the API
render.yaml       Render blueprint (the API; the database is on Neon)
render.staging.yaml   the same for a separate test copy, see docs/OPERATIONS.md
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
npm run lint ; npm test ; npm run build
```

On Windows, open the folder with a **capital** drive letter (`cd D:\...`, not `d:\...`) before `npm test`. With a lowercase one, Vitest stops with "failed to find the runner".

**Updating packages:** `requirements.txt` lists what the app uses and `constraints.txt` pins everything those packages bring along. To update, change the version in `requirements.txt`, install into a fresh virtual environment without the `-c constraints.txt` line, run the tests, and copy the versions from `pip freeze` into `constraints.txt`. Keep the `uvloop` line: it is only installed on Linux, so a freeze on Windows leaves it out.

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
   - If Neon offers extras (Auth, AI Gateway, Functions, Realtime), skip them. ReelMind has its own login and runs its API on Render. Object Storage is optional: see [Profile pictures](#profile-pictures).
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
   - `PROXY_SECRET`: a long random value, from `python -c "import secrets; print(secrets.token_urlsafe(48))"`. Vercel needs the same one in step 3.
   - `PUBLIC_URL`: the website address again. Links in emails use it.

   Render generates `JWT_SECRET` itself.
3. Wait for the first deploy. It installs the dependencies, runs the migrations on Neon (creating every table), then starts the API.
4. Check it:
   - `https://reelmind-api-XXXX.onrender.com/ping` should return `{"status":"ok","commit":"..."}`.
   - `/health` should return `{"status":"ok","database":"connected"}`.
5. Optional: load films from your own computer. See [Working on the production database](#working-on-the-production-database). Search also adds films on its own as people search.

From now on, a push to `main` redeploys the API **only after the GitHub Actions checks pass** (`autoDeployTrigger: checksPass`).

### 3. Vercel: the website
1. In `frontend/vercel.json`, replace `REPLACE-WITH-YOUR-API.onrender.com` with your Render API's host. Commit and push.
2. In Vercel, choose **Add New → Project** and pick the repo:
   - **Root Directory:** `frontend`. The Vite preset is detected automatically.
   - **Environment variables:** `VITE_API_URL=/api`, and `PROXY_SECRET` with the same value as on Render. Don't put `VITE_` in front of the secret: everything called `VITE_…` is visible to visitors.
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
- **Vercel deploys every push,** even if CI fails, until you turn on the checks in [Make production wait for CI](#make-production-wait-for-ci).
- **Docker:** `backend/Dockerfile` is there for hosts that run containers (Cloud Run, Fly.io, a VPS). This setup doesn't use it.
- **Trying the `/api` forwarding locally:**
  - set `VITE_API_URL=/api` in `frontend/.env.local`
  - set `COOKIE_PATH=/api/auth` in `backend/.env`
  - restart both. `vite.config.ts` has the same forwarding as `vercel.json`.

### Visitor addresses

The API limits login attempts per visitor, so it has to know who is calling. Visits through the website reach it from Vercel's servers, so `frontend/middleware.ts` passes the visitor's address on, with `PROXY_SECRET` as proof. Without the secret, visitors who come through the website may be counted together.

**Check it after the first deploy.** Log in with a wrong password on the website, then look for `login_failed` in Render's logs. `via` should say `website`, and `ip` should be your own address.
- `cloudflare` or `socket` means the secret is missing, differs between the two services, or isn't reaching the API.
- This has been tested in code but not on a live deploy, and Vercel doesn't document whether a changed header is passed on to an outside address. So do check.

The middleware runs for each `/api` request and counts towards Vercel's free usage.

### Profile pictures

Uploads are off in production until there is somewhere to keep them: Render wipes its disk on every deploy. Any S3-compatible bucket works. Neon has Object Storage in the Singapore region; check what your plan includes first.

1. Create a **private** bucket and an access key for it.
2. In Render's **Environment** tab, set `STORAGE_BACKEND=s3`, `S3_BUCKET`, `AWS_ENDPOINT_URL_S3`, `AWS_REGION`, `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`.
3. Upload a picture on the site, redeploy, and check it's still there.

This has been tested with a local folder and a stand-in bucket server, not yet with a real bucket.

### Email

Email verification and password reset stay hidden while `EMAIL_BACKEND` is `off`. **Until you turn it on, someone who forgets their password can't get back in.** To turn it on with Brevo:

1. Create an account and verify a sender address.
2. In Render, set `EMAIL_BACKEND=brevo`, `BREVO_API_KEY` and `EMAIL_FROM`, and check that `PUBLIC_URL` is right.
3. Ask for a reset on the site and follow the link.

The API sends at most 100 verification and 150 reset emails a day; check that your plan allows that many. The request to Brevo is tested against a stand-in; real sending hasn't been tried yet. In development, `EMAIL_BACKEND=log` prints emails to the terminal.

### Undo a deploy

Code and database must match, so the order matters.

- **Normally,** roll back to the previous deploy in Render and in Vercel. A release may include a migration: the API starts with `scripts/migrate.py`, which leaves a newer database alone, and migrations only add things. GitHub can do this for you: see [Releases and rollbacks](docs/OPERATIONS.md#3-releases-and-rollbacks).
- **To a version from before `scripts/migrate.py`** (December 28, 2026), fix forward with a new commit instead. That version stops at a database it doesn't know.
- **To go back to before the social features anyway,** make a [backup](#backups-and-recovery) first. This deletes all connections, groups, notifications, privacy settings and preferences. Then, with the **new** code still checked out, run this from `backend/`, and only after that roll back the code:

  ```powershell
  $env:DATABASE_URL = Read-Host "Neon connection string (direct)"   # this window only
  alembic downgrade a04ad56167bc
  Remove-Item Env:DATABASE_URL                                      # back to your local database
  ```

### Make production wait for CI

The API already waits: `render.yaml` sets `autoDeployTrigger: checksPass`. The website needs two settings, both changed by hand in a dashboard. Menu names change over time, so check them there.

1. **GitHub: protect `main`.** In the repo, open **Settings → Rules → Rulesets** (or **Settings → Branches**) and add a rule for `main`:
   - require a pull request before merging
   - require status checks to pass, and choose the CI jobs, `backend` and `frontend`. A check appears in the list only after it has run once.
   - block force pushes.

   Changes then reach `main` only through a pull request with green checks.
2. **Vercel: hold the production release.** In the project's **Settings**, find **Deployment Checks** and add the same two GitHub checks. Vercel then builds each push but doesn't move the production address to it until they pass.

To test it, open a pull request with a failing test: GitHub should refuse to merge it.

## Working on the production database

Scripts use your local `DATABASE_URL` unless you say `--target production`. They then read the address from `REELMIND_REMOTE_DATABASE_URL`, which the API, Alembic and pytest never look at. Don't put the Neon address in `DATABASE_URL` on your computer: `alembic` and the API would use it too.

From `backend/`, in PowerShell:

```powershell
# Read-Host keeps the password out of your command history.
$env:REELMIND_REMOTE_DATABASE_URL = Read-Host "Neon connection string (direct)"

python -m scripts.seed_tmdb --pages 5 --target production     # load popular films
python -m scripts.repair_genres --target production --dry-run # list films with no genres
python -m scripts.repair_genres --target production           # fix them

Remove-Item Env:REELMIND_REMOTE_DATABASE_URL                  # when you're done
```

- Before writing, a script shows the host and database name (never the password) and asks you to type the host name. For an unattended run, pass `--confirm-host <host>`; it must match exactly.
- A script refuses to write if `DATABASE_URL` itself points at another computer.
- `seed_tmdb` also refreshes every film already stored. It saves one film at a time and holds no database lock while waiting for TMDB, so the site stays usable.
- `repair_genres` only touches films that have no genre, so it's safe to run again. If one film fails, it carries on and lists the failure at the end.
- Migrations run on Render at each start. A migration that can't get a table lock within 5 seconds fails instead of blocking the site; deploy again at a quieter time.

## Looking after the live site

Monitoring, response times, tracing, automatic rollback, and what to do when it grows: [docs/OPERATIONS.md](docs/OPERATIONS.md).

## Backups and recovery

A backup holds email addresses and password hashes. Keep it private, and keep a copy somewhere other than this computer. GitHub can make one every night, encrypted: see [Backups in OPERATIONS.md](docs/OPERATIONS.md#2-backups). Also make one by hand before a bulk change.

The backup covers the database only. Uploaded files, such as profile pictures, live in file storage (a local folder in development, a storage bucket in production) and need copying separately. After an older backup is restored, some accounts may point at pictures that no longer exist; the site then shows their initials.

### Back up

```powershell
python -m scripts.backup_db                       # local database
python -m scripts.backup_db --target production   # needs REELMIND_REMOTE_DATABASE_URL
```

The file goes to `ReelMind-backups` in your home folder, outside the repo (`--out <folder>` changes it). The script uses `pg_dump`'s custom format, reads the whole file back, and prints its size and table count.

`pg_dump` must be **at least as new as the server**. If Neon runs PostgreSQL 18, install the PostgreSQL 18 command-line tools and set `$env:PG_BIN` to their `bin` folder. The scripts look in `PG_BIN`, then `PATH`, then `C:\Program Files\PostgreSQL\17\bin`.

### Check that a backup restores

A backup you have never restored is only a hope. Practise with:

```powershell
python -m scripts.restore_db "$HOME\ReelMind-backups\<file>.dump" --drop-after
```

It creates a scratch database on your own PostgreSQL, restores into it and checks:
- the migration version is there
- the number of rows in each table (compare them with what you expect)
- each film's rating, review, like and dislike counters match the real rows, and the triggers that maintain them exist.

`--drop-after` removes the scratch database. Without it the database is kept for you to inspect; choose its name with `--db`, which must start with `reelmind_restore_`. The script refuses any other name, an existing database, or a remote server.

Restoring runs whatever SQL the file contains, so only restore backups you made yourself. `pg_restore` must be at least as new as the `pg_dump` that wrote the file, and a dump of a newer server may not load into an older one.

### Recover production

The scripts deliberately can't write a backup over production. Recovery is manual:

1. **Stop and look.** Work out when the damage happened. Neon can restore a database to an earlier moment from its dashboard; how far back depends on your plan, so check there first. That loses less than an old backup file.
2. To recover from a file instead, first prove it restores (above).
3. In Neon, create a **new, empty** database. Keep the damaged one until you're sure.
4. Restore into it, using the new database's direct host, user and name:

   ```powershell
   $env:PGHOST = "<host>"; $env:PGUSER = "<user>"; $env:PGSSLMODE = "require"
   $env:PGPASSWORD = Read-Host "Password"
   pg_restore --no-owner --no-privileges --exit-on-error -d <database> <file>.dump
   Remove-Item Env:PGHOST, Env:PGUSER, Env:PGSSLMODE, Env:PGPASSWORD
   ```

5. In the new database, run `DELETE FROM refresh_tokens;` in Neon's SQL editor. A backup brings old sign-in sessions back, including ones that were logged out since.
6. In Render, change `DATABASE_URL` to the new connection string and redeploy. The start command applies any newer migrations.
7. Check the site, as in [Check everything](#5-check-everything). Anything written after the backup is gone, and accounts deleted since then are back.

## Data

Film data and images come from [TMDB](https://www.themoviedb.org/). This product uses the TMDB API but is not endorsed or certified by TMDB.
