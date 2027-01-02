# Running ReelMind in production

For whoever runs the live site: what watches over it, what happens when something breaks, and what you can switch on. Setting it up the first time is in the [README](../README.md#deploy); why it is built this way is in [ARCHITECTURE.md](ARCHITECTURE.md).

Everything here is free unless a price is named. Prices and free plans change, so check them before relying on one.

## 1. What to switch on

The code is ready for all of these. Each stays off until you add its setting.

| What | Where | Settings | Without it |
|---|---|---|---|
| Nightly backups | GitHub | [Backups](#2-backups) | You make backups by hand |
| Release check and automatic rollback | GitHub | [Releases](#3-releases-and-rollbacks) | You check each release, and go back by hand |
| Response times (`/metrics`) | Render | `METRICS_TOKEN` | p95 only appears in the logs |
| Tracing | Render | `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS`, `OTEL_SAMPLE_RATIO` | No traces |
| Shared cache | Render | `REDIS_URL` | Each server keeps its own cache in memory |
| Two-factor sign-in | Render | `TWO_FACTOR_KEY`, see [below](#7-two-factor-sign-in) | Nobody can switch it on |
| Error tracking | Render | `SENTRY_DSN`, see [below](#error-tracking) | Errors are only in the logs |
| Staging | Render, Neon, Vercel, GitHub | [Staging](#8-staging) | You test on your own computer |
| Exact "where to watch" links | Render | `WIKIDATA_USER_AGENT` | Links open a search on the service |

With one server, a shared cache gains little: it only survives restarts. Turn it on before you add a second server.

## 2. Backups

`.github/workflows/backup.yml` runs every night. It dumps the database, **restores the dump into an empty database to prove that it works**, encrypts it, stores it in a private bucket, and deletes old ones. It keeps the newest 14, and the last one of each of the latest 6 months.

Neon also keeps a history you can go back to, but on its free plan only for hours. A mistake you notice next week needs a backup.

**Turn it on**

1. Create a **private** bucket at any S3-compatible service, with its own access key. Don't reuse the key the API has for pictures: whoever gets into the API must not reach the backups.
2. In GitHub, open **Settings → Secrets and variables → Actions** and add these **secrets**:

   | Secret | Value |
   |---|---|
   | `BACKUP_DATABASE_URL` | Neon's direct connection string. Best: a role that may only read. |
   | `BACKUP_PASSPHRASE` | 20 or more random characters. **Also keep it in your password manager: without it no backup can be opened.** |
   | `BACKUP_S3_ENDPOINT`, `BACKUP_S3_BUCKET`, `BACKUP_S3_REGION` | From the bucket's service |
   | `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY` | The bucket's own key |

3. Under **Variables**, add `BACKUPS_ON` = `true`.
4. Open **Actions → Backup → Run workflow** and check that it turns green.

GitHub emails you when a run fails. It also **switches scheduled workflows off after 60 days without activity in a public repository**, and tells you by email: switch it on again there.

**Open a backup**

```powershell
gpg --output backup.dump --decrypt reelmind-remote-....dump.gpg   # asks for the passphrase
python -m scripts.restore_db backup.dump --drop-after             # from backend/: practise restoring
```

To put it back into production, follow [Recover production](../README.md#recover-production). Uploaded pictures are not in the backup.

## 3. Releases and rollbacks

1. You merge to `main`. CI runs the tests against a real PostgreSQL.
2. If they pass, Render builds the API and starts it with `python -m scripts.migrate`, which updates the database first. If the build, the migration or the start fails, Render keeps the old version.
3. `.github/workflows/release.yml` waits until the new version is live (`GET /ping` shows its commit; a push that didn't touch `backend/` needs no new version). If Render hasn't started after 3 minutes, it asks for the deploy itself. Then it checks the new version by asking for a few real things: the database, the film list, the genres, the website.
4. If the API fails that check, it tells Render to go back to the last deploy that worked, and checks that one. The run turns red either way, so you get an email.

**Turn it on:** in the same GitHub page, add the **variables** `API_URL` (the API's own address) and `SITE_URL` (the website), and the **secrets** `RENDER_API_KEY` (Render → Account settings → API keys) and `RENDER_SERVICE_ID` (starts with `srv-`). Without the two secrets it does nothing, and says "Not checked". A Render key can do anything in your Render account: treat it like a password.

**The rule that makes going back safe: a migration may only add.** The database is never rolled back, so the previous version of the code must work on the newer database. `scripts/migrate.py` then leaves the database alone and starts. To remove a column, stop using it in one release and drop it in a later one.

> The first release that contains `scripts/migrate.py` can't be rolled back this way: the version before it still starts with `alembic upgrade head`, which stops at a database version it doesn't know. (If you must: in Render, first shorten the start command to the `uvicorn ...` part.) So add `API_URL` once that release is live and works.

**The website and the API deploy separately,** and Vercel is usually done first. For a few minutes, new features on the site can say "try again". To avoid that with a big release, wait for Render before you promote the Vercel deploy.

**The website** is on Vercel: open **Deployments**, pick the last good one, choose **Instant Rollback**.

## 4. Watching it

| Question | Where |
|---|---|
| Is it up? | UptimeRobot asks `/ping` every 5 minutes |
| Is a page slow? | Render's logs: every 15 minutes one line per route with `p50_ms` and `p95_ms`. A p95 above `SLOW_P95_MS` (1000) is a warning, `slow route` |
| What went wrong for this person? | Every error answer has a `request_id`. Search for it in the logs |
| Where did the time go? | Tracing: the request, its queries, and the calls to other services |
| Did an email fail? | Search the logs for `job failed`. `gave_up: true` means it won't be tried again |
| Do rate limits see each visitor? | Sign in on the website with a wrong password, then search the logs for `login_failed`: `via` must be `website`. If not, `PROXY_SECRET` is missing or differs between Vercel and Render, and all of them share one limit |

**p95** is the time that 95 of 100 requests stay under. An average hides the slow ones.

`GET /metrics` returns the same numbers in Prometheus's format, for a tool that draws graphs and sends alerts, such as Grafana Cloud. Send `METRICS_TOKEN` as a Bearer token. In Grafana, the p95 per route is:

```text
histogram_quantile(0.95, sum by (le, route) (rate(reelmind_request_seconds_bucket[15m])))
```

### Error tracking

An error tracker groups the same crash into one entry, counts it, and emails you the first time. The code speaks the protocol of [Sentry](https://sentry.io), which other services such as GlitchTip also accept.

1. Make a free account and a project of the type "FastAPI". Sentry's free plan is for one person, with a monthly limit on errors; check it when you sign up.
2. Put the project's DSN in Render as `SENTRY_DSN`.
3. In its settings, choose the EU region if you prefer it, and keep "scrub IP addresses" on.

It receives the kind of error, the lines of code, the route and the request ID. It never receives the visitor's address, cookies, what they typed, or the values of variables. Errors in the browser are sent to our own API first (`POST /client-errors`), which cuts them down and limits how many one visitor can send, so the website contacts no tracker.

**Tracing** goes to any service that accepts OpenTelemetry over HTTP. Set `OTEL_EXPORTER_OTLP_ENDPOINT` to its base address (without `/v1/traces`) and the headers it asks for. One request in ten is recorded. Search text, visitors' addresses and query values are left out.

### Is it healthy?

| Address | Asks | Use it for |
|---|---|---|
| `GET /ping` | Is the program running? Touches nothing else. Shows its commit | UptimeRobot, Render's health check |
| `GET /health` | Can it do its work? 503 without the database. Redis is reported as `connected`, `down` or `in memory`, and never makes it fail, because the site works without it | Looking yourself, the release check |

Never point a frequent check at `/health`: it keeps Neon awake and uses up its free hours.

## 5. When something else is down

| Down | What visitors notice |
|---|---|
| TMDB | Search finds only stored films; "where to watch" and actor pages say to try again |
| Wikidata | "Where to watch" links open a search instead of the film |
| Picture bucket | Initials instead of pictures; uploads say to try again |
| Email service | Nothing: the email is tried again after 30 seconds, 2 minutes, 10 minutes and 1 hour |
| Redis | Nothing: the API asks the database |
| Database | Nearly everything stops, with a clear "please try again" |

Each outside service has a time limit and a **circuit breaker**: after 3 failures in a row it is left alone for 30 or 60 seconds, then one request tries it again.

## 6. Growing

Do these in order, and only when the measurements ask for it.

1. **A paid Render plan** (from about $7 a month) removes the 512 MB, shared-CPU limit. Zero code changes.
2. **A paid Neon plan** when the free compute hours run out.
3. **A second server.** Raise the instance count in Render, which needs a paid plan. Render then spreads the requests between the servers (load balancing). The code is ready: sign-ins, rate limits and jobs are all in PostgreSQL. First set `REDIS_URL`, and keep `servers x (DB_POOL_SIZE + DB_MAX_OVERFLOW)` under the database's connection limit.

What a second server changes: the limit on password checks and picture uploads at one time, and the requests-per-minute ceiling, count per server.

## 7. Two-factor sign-in

Members can protect their account with an authenticator app. Their secrets are stored encrypted, and `TWO_FACTOR_KEY` is what opens them.

```powershell
python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
```

- **Keep a copy in your password manager.** It is not in the backups. Without it, members with two-factor can only sign in with their recovery codes.
- To change it, put the new key in front and keep the old one: `new,old`.
- **Don't roll back the API to a version from before two-factor existed** once people use it: that version doesn't know about it and lets them in with only their password. The automatic rollback goes back one or two deploys, so this matters for the first releases after it.
- An older **website** can't sign those members in at all, so the same goes for Vercel's Instant Rollback.

## 8. Staging

A second copy of the site, with made-up people, to try a release before visitors get it. It shares nothing with production: its own database, secrets and branch. It shows a ribbon, and refuses to send real email.

```text
your branch ──PR──► staging ──► staging site: try it ──PR──► main ──► the live site
```

**Set it up once** (all on free plans)

1. **Neon:** make a new **project**, not a branch of the production project: a branch would start as a copy of real people's data. Copy the direct connection string.
2. **Render:** make a **second workspace**. Free hours are counted [per workspace](https://render.com/docs/free), and the live API uses nearly all of the first one's. There, choose **New → Blueprint**, pick this repository, and set the blueprint path to `render.staging.yaml`. Use new values for every secret.
3. **GitHub:** create the branch `staging` from `main`. Add the variable `STAGING_API_URL` (the staging API's address), so that each staging deploy is checked.
4. **Vercel:** in **Settings → Environment Variables**, add these for **Preview** only: `VITE_API_URL` = `/api`, `API_ORIGIN` = the staging API's address, `PROXY_SECRET` = the staging one. Vercel gives the branch its own address; put it in the staging API's `CORS_ORIGINS` and `PUBLIC_URL`.
5. **Films and people,** from `backend/`:

   ```powershell
   $env:REELMIND_STAGING_DATABASE_URL = Read-Host "Staging connection string"
   python -m scripts.seed_tmdb --pages 10 --target staging
   python -m scripts.seed_demo --target staging    # prints a password for all of them
   Remove-Item Env:REELMIND_STAGING_DATABASE_URL
   ```

A preview without `API_ORIGIN` has no API at all. It can never reach the live one by accident.

**On the first staging deploy, sign in, reload, and check that you are still signed in.** The login cookie takes a new path there (`frontend/middleware.ts`), which could only be tested without Vercel.

**Each release:** merge into `staging`, wait for the green check, try what changed, then open a pull request from `staging` to `main`. The free staging server sleeps after 15 minutes, so its first page takes about a minute.

## 9. Switching a feature off

`sign_up`, `groups`, `reviews`, `uploads` and `two_factor` can be switched off without a deploy, for example during abuse. The API refuses them, and the website hides them. Reading reviews and signing in with two-factor keep working.

```powershell
python -m scripts.flags                                  # show them (your own computer)
python -m scripts.flags groups off --target production   # noticed within 30 seconds
python -m scripts.flags groups on --percent 10 --user alice --target production
```

`ROW_SECURITY=false` in Render switches off the [second lock](SECURITY.md#who-can-see-what) in the database. Use it only if that lock turns out to block something it shouldn't; the normal checks stay on.

## 10. Updates

- **Dependabot** opens pull requests once a month: small updates together, each new major version alone. CI tests them, and you merge.
- **Security fixes** don't wait for that. Switch on **Settings → Advanced Security → Dependabot security updates** in GitHub.
- `.github/workflows/dependencies.yml` checks every week whether a package we use has a known vulnerability. An ignored one is listed there with the reason.
