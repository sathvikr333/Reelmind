# ReelMind Architecture

How ReelMind works today, why it's built this way, and what was left out on purpose. The day-by-day history is in [ROADMAP.md](ROADMAP.md); how to run and deploy it is in the [README](../README.md); looking after the live site is in [OPERATIONS.md](OPERATIONS.md).

## 1. The parts

```text
Browser ──HTTPS──► Vercel ── the website (React, static files)
                     │
                     └─ /api/* ─► middleware.ts ─► Render: FastAPI ──► Neon: PostgreSQL
                                                     │
                                                     ├──► TMDB          film data
                                                     ├──► Wikidata      film ids on streaming services (optional)
                                                     ├──► Redis         shared cache (optional)
                                                     ├──► S3 bucket     profile pictures (optional)
                                                     ├──► Brevo         email (optional)
                                                     └──► Sentry        errors, without personal data (optional)
```

- The website and the API are **separate apps** that only exchange JSON over HTTP.
- The browser sees one address. Vercel forwards `/api/*`, so the login cookie is first-party.
- The API keeps no user data in memory. Everything lives in Postgres, so several copies could run side by side. A few in-memory caches (actors, "have we asked TMDB this today") only save work, and may differ between copies.
- Optional services are off until configured. The website hides what needs email or pictures (`GET /features`); it works the same without the others.

## 2. Inside the API

```text
request
  │  observability.py   request ID, log line, response time, trace, body size limit
  │  throttle.py        requests per minute, per visitor
  ▼
routers/                one file per area: check input, permissions and rate limits; return a schema
  │
  ├─ privacy.py         who may see what, as SQL conditions
  ├─ rls.py             the same again inside PostgreSQL, as a second lock
  ├─ flags.py           features that can be switched off without a deploy
  ├─ people.py          finding a member, relationships, locks on a pair of people
  ├─ group_rules.py     roles, leaving, handing over ownership
  ├─ notifications.py   writes notifications in the same transaction as their cause
  ├─ sessions.py        sign-in sessions and refresh tokens
  ├─ two_factor.py      codes from an authenticator app, recovery codes
  ├─ undo.py            a short-lived copy of what was deleted
  ├─ stats.py           analytics, in SQL
  ├─ idempotency.py     the same request sent twice creates one thing
  ├─ jobs.py            work for after the response, tried again if it fails
  ▼
models.py ──► PostgreSQL     constraints and triggers are the last line of defence
```

Talking to the outside: `tmdb.py`, `catalog.py`, `catalog_fill.py` (films), `watch_providers.py`, `watch_links.py` and `wikidata.py` (where to watch), `people_info.py` (actors), `storage.py`, `images.py` (pictures), `mailer.py` and `emails.py` (email). Each goes through a circuit breaker and a time limit (`breaker.py`). Unexpected errors, ours and the browser's, go through `error_tracking.py`.

Beside the requests, one worker thread runs the jobs, and once a day deletes what is too old (`housekeeping.py`).

There is no general "services" layer. Most routes are one query, and a layer that only passes calls along would add files without adding clarity. A shared rule gets its own module as soon as two routes need it.

Two kinds of model are easy to mix up:

| | Pydantic **schemas** | SQLAlchemy **models** |
|---|---|---|
| Represents | JSON going in and out | A database table |
| Why separate | The API must not expose everything that's stored, such as `password_hash` | |

## 3. Data model

```text
User ──< Rating, Review, MovieReaction, WatchlistItem, DiaryEntry >── Movie >──< Genre
User ──< RefreshToken, EmailToken, RecoveryCode
User ──  TwoFactor                 the encrypted secret
User ──< Connection >── User        one row per pair, lower id first
User ──< Block >── User
Group ──< GroupMember >── User      owner, admin or member; one owner per group
Group ──< GroupInvitation, GroupBan >── User
Group ──< GroupMovie >── Movie      recommended or on the shared watchlist
GroupMovie ──< GroupMovieVote >── User
Group ──< GroupEvent                the feed
User ──< Notification
Job, IdempotencyKey, RateLimitHit, DeletedItem   bookkeeping, deleted after a while
FeatureFlag                         only what differs from the code
```

`A ──< B` means "one A has many B". The migrations in `backend/migrations/` are the source of truth.

- **Connections go both ways,** unlike following. Storing the pair as (lower id, higher id) with a unique key makes it impossible to have two rows for the same two people.
- **Privacy settings are columns, preferences are JSON.** Privacy is used in `WHERE` clauses and needs CHECK constraints. Preferences are only read back whole, so a new one needs no migration.
- **Film counters** (ratings, reviews, likes) are kept by triggers, so they can't drift from the rows.

## 4. How the important flows work

**Signing in.** The attempt is counted first, then the password is checked, and a correct one takes the count back. The answer holds a 15-minute access token, which the website keeps in memory, and a 30-day refresh cookie that scripts can't read. Each refresh replaces the cookie. If an old one is used again later, someone copied it, and all the user's sessions end.

**Signing in with two-factor.** A correct password gives no session, only a ticket that is valid for 5 minutes and for nothing else. The ticket and a code from the app (or a recovery code) give the session. A code works once, and tries are counted per account.

**Losing the connection isn't signing out.** The website forgets the user only when the server says the session is over. If the server can't be reached, it keeps trying.

**Reading someone's data.** The route adds `visible(viewer, section)` to the query. It is true for your own data. Otherwise there must be no block between you, and both the profile and that section must be open to you.

**The second lock.** Each transaction of an ordinary request first switches to a weaker database role and says who is asking. PostgreSQL's row-level security then hides every row that person may not see, and refuses changes to rows that aren't theirs, even if a route forgot to check. That role can't read password hashes, sessions or two-factor secrets at all. The switch ends with the transaction, so it can't leak to the next request on the same connection. It costs about half a millisecond per transaction.

**Undoing a delete.** Deleting a review, a diary entry or a watchlist film saves a copy in the same transaction, and the answer carries its id in `X-Undo-Id`. For 5 minutes, `POST /me/undo/{id}` puts it back with its old date. If you have written a new review of that film since, it refuses instead of overwriting it.

**Adding a film to a group.** In one transaction: lock the group, check membership, insert the film, write the feed event and notify members. If any step fails, none of it happened.

**Uploading a picture.** The browser crops and shrinks it. The server checks the size from the header before decoding, rebuilds the image as a 320-pixel WebP, stores it under a new random name, points the user at it, then deletes the old file. A new name each time means browsers can cache pictures safely.

**Searching a film nobody has searched before.** The API returns what the database has, asks TMDB and saves the results. No database connection is held during the TMDB call.

**Opening an actor.** One TMDB call returns the person and every film they acted in. It is checked, compressed and kept in memory for a day, so all pages of the filmography come from that one call. When a page lists films we don't have, only those are saved, so every card can link to a normal film page. Over the daily limits a film is still listed, without a link.

**Where to watch.** TMDB answers for all countries at once, so one call per film serves everybody for 12 hours. When TMDB can't be asked, the answer is 503, not an empty list: "we couldn't check" isn't "nowhere".

TMDB names the services but gives no link to them. For Netflix, Prime Video, Apple TV and JioHotstar we look up the film's official id on Wikidata and build the address from a fixed template, so the button opens the film itself. Without an id, or for a few other services, the link opens that service's search. For services where we couldn't verify an address there is no link.

**Work after the response.** Sending an email or deleting an old picture is a row in `jobs`, written in the same transaction as its cause, so neither can happen without the other. After the response, the worker does it and deletes the row. If it fails, it is tried again up to four times. The worker sleeps until it is told about work or a retry is due; it never polls, because that would keep the free database awake.

**The same request twice.** A phone sends "log this watch", loses the answer and sends it again. Without help that is a second diary entry. The website sends an `Idempotency-Key`, the same on every try. The API saves the key together with the entry, and answers a repeat with the entry it already made. Only `POST /me/diary` and `POST /groups` need this: other changes are safe to repeat.

**Browsing.** Film lists, genres and similar films are the same for everybody, so they are kept for 5 minutes (lists) or an hour. A hit doesn't touch the database. Nothing about a person is ever cached, and the film page itself isn't either.

**The CDN.** Vercel's network serves the website's files from near the visitor, and they never change under the same name, so browsers keep them for a year. Every API answer says `no-store` unless a route decides otherwise. Only the public film lists do, and only for guests: the CDN keeps them for a minute, and may serve an old copy for 5 more while it fetches a new one.

## 5. Rules for changing the code

- **Lock order: groups (lowest id first), then the user, then refresh tokens.** Taking them in another order can deadlock.
- **Never hold a database connection while waiting** for TMDB, a password hash or an upload. The pool is small.
- **Every route that returns someone's data goes through `privacy.py`.**
- **A new table needs three things for row-level security:** a line in `rls.GRANTS`, policies in its migration, and a test in `test_rls.py`. Without them, ordinary requests can't touch it. The test suite runs as the weak role, so a forgotten one shows up.
- **A new route that deletes something people made** should offer undo, or ask first.
- **Never write the film counters from Python.** The triggers own them.
- **Pages of a list use cursors**, not page numbers.
- **Errors are always `{"detail": ...}`,** with a `code` when the website has to react to a specific case.
- **Migrations only add.** The old API is still serving while one runs, and must work on the new database after a rollback. Remove a column one release after the code stops using it.
- **Work that must not get lost is a job,** added with `queue.add()` before the commit. Its payload holds ids only, never a token or an address, and running it twice must do no harm.
- **Every call to another service has a time limit and a breaker.**
- **The API and the website deploy separately.** A new website can meet an old API for a few minutes, so change the API in ways old clients survive.

## 6. Decisions

| Choice | Why | What it costs |
|---|---|---|
| PostgreSQL for everything, including rate limits | One thing to run, transactions across all of it, free plan | A write per login attempt |
| Sync SQLAlchemy | Simpler to read and debug; FastAPI runs the routes in threads | At most 40 requests at a time per process |
| Redis is optional, and only a cache | One server doesn't need it, and no feature may stop without it | Two ways to run, so CI tests both |
| Actors and streaming services in memory, not in tables | They change often, and nothing of ours refers to them | Asked again after a restart; no "films we have with this actor" query |
| The job queue is a PostgreSQL table | A job is saved with its cause, and there is nothing else to run | Not for thousands of jobs a second |
| No site-wide administrator | No feature needs one; roles exist inside groups | Taking down a review means editing the database |
| Row-level security by switching role | The owner of a table isn't bound by its policies; one role change needs no second password or pool | Rules live in two places, and both must be changed |
| Feature flags in our own table | Five switches don't justify a service | No dashboard, only a script |
| Browser errors go through our API | No third-party script on the site, no visitor data to a third party | Fewer details per error |
| Two-factor with an app, not by SMS | Free, and SMS can be hijacked | Losing the phone and the recovery codes means losing the account |
| Metrics and tracing without a vendor | Prometheus and OpenTelemetry formats are read by any service | You choose and connect one yourself |
| Own login instead of a provider | The point of the project is to learn it | Security is ours to maintain |
| Pictures served through the API | The bucket stays private | API traffic; browsers cache pictures for a day |
| Notifications are fetched, not pushed | No open connections on a free server | They can be a little late |
| Plain CSS with tokens | Full control over the look, no framework to learn | More CSS to write |

## 7. Known limits

Security has its own page: [SECURITY.md](SECURITY.md).

- Render's free server has 512 MB of memory. Password hashing and picture decoding are limited so they fit.
- A film's average and histogram include ratings from private accounts, as anonymous totals. On a film with very few ratings, someone could guess whose they are.
- Sign-up says when an email is already registered. Hiding that needs working email.
- Backups don't include profile pictures.
- Film lists can show our own rating counts up to 5 minutes late.
- There is one server, so a restart is a short interruption. See [Growing](OPERATIONS.md#6-growing).
- Film posters are JPEG: TMDB doesn't offer WebP, and converting them ourselves would cost more than it saves.

## 8. Not built yet

Recommendations, "films like this" based on taste, AI search (embeddings with pgvector), custom lists and moderation tools. More servers come when measurements say they're needed.
