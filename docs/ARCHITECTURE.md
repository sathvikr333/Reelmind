# ReelMind Architecture

How ReelMind works today, why it's built this way, and what was left out on purpose. The day-by-day history is in [ROADMAP.md](ROADMAP.md); how to run and deploy it is in the [README](../README.md).

## 1. The parts

```text
Browser ──HTTPS──► Vercel ── the website (React, static files)
                     │
                     └─ /api/* ─► middleware.ts ─► Render: FastAPI ──► Neon: PostgreSQL
                                                     │
                                                     ├──► TMDB          film data
                                                     ├──► S3 bucket     profile pictures (optional)
                                                     └──► Brevo         email (optional)
```

- The website and the API are **separate apps** that only exchange JSON over HTTP.
- The browser sees one address. Vercel forwards `/api/*`, so the login cookie is first-party.
- The API keeps no user data in memory. Everything lives in Postgres, so several copies could run side by side. A few in-memory caches (film lists, "have we asked TMDB this today") only save work, and may differ between copies.
- The two optional services are off until configured, and the website hides what needs them (`GET /features`).

## 2. Inside the API

```text
request
  │  observability.py   request ID, log line, body size limit
  ▼
routers/                one file per area: check input, permissions and rate limits; return a schema
  │
  ├─ privacy.py         who may see what, as SQL conditions
  ├─ people.py          finding a member, relationships, locks on a pair of people
  ├─ group_rules.py     roles, leaving, handing over ownership
  ├─ notifications.py   writes notifications in the same transaction as their cause
  ├─ sessions.py        sign-in sessions and refresh tokens
  ├─ stats.py           analytics, in SQL
  ▼
models.py ──► PostgreSQL     constraints and triggers are the last line of defence
```

Talking to the outside: `tmdb.py`, `catalog.py`, `catalog_fill.py` (films), `watch_providers.py` (where to watch), `people_info.py` (actors), `storage.py`, `images.py` (pictures) and `mailer.py` (email).

There is no general "services" layer. Most routes are one query, and a layer that only passes calls along would add files without adding clarity. A shared rule gets its own module as soon as two routes need it.

Two kinds of model are easy to mix up:

| | Pydantic **schemas** | SQLAlchemy **models** |
|---|---|---|
| Represents | JSON going in and out | A database table |
| Why separate | The API must not expose everything that's stored, such as `password_hash` | |

## 3. Data model

```text
User ──< Rating, Review, MovieReaction, WatchlistItem, DiaryEntry >── Movie >──< Genre
User ──< RefreshToken, EmailToken
User ──< Connection >── User        one row per pair, lower id first
User ──< Block >── User
Group ──< GroupMember >── User      owner, admin or member; one owner per group
Group ──< GroupInvitation, GroupBan >── User
Group ──< GroupMovie >── Movie      recommended or on the shared watchlist
GroupMovie ──< GroupMovieVote >── User
Group ──< GroupEvent                the feed
User ──< Notification
```

`A ──< B` means "one A has many B". The migrations in `backend/migrations/` are the source of truth.

- **Connections go both ways,** unlike following. Storing the pair as (lower id, higher id) with a unique key makes it impossible to have two rows for the same two people.
- **Privacy settings are columns, preferences are JSON.** Privacy is used in `WHERE` clauses and needs CHECK constraints. Preferences are only read back whole, so a new one needs no migration.
- **Film counters** (ratings, reviews, likes) are kept by triggers, so they can't drift from the rows.

## 4. How the important flows work

**Signing in.** The attempt is counted first, then the password is checked, and a correct one takes the count back. The answer holds a 15-minute access token, which the website keeps in memory, and a 30-day refresh cookie that scripts can't read. Each refresh replaces the cookie. If an old one is used again later, someone copied it, and all the user's sessions end.

**Losing the connection isn't signing out.** The website forgets the user only when the server says the session is over. If the server can't be reached, it keeps trying.

**Reading someone's data.** The route adds `visible(viewer, section)` to the query. It is true for your own data. Otherwise there must be no block between you, and both the profile and that section must be open to you.

**Adding a film to a group.** In one transaction: lock the group, check membership, insert the film, write the feed event and notify members. If any step fails, none of it happened.

**Uploading a picture.** The browser crops and shrinks it. The server checks the size from the header before decoding, rebuilds the image as a 320-pixel WebP, stores it under a new random name, points the user at it, then deletes the old file. A new name each time means browsers can cache pictures safely.

**Searching a film nobody has searched before.** The API returns what the database has, asks TMDB and saves the results. No database connection is held during the TMDB call.

**Opening an actor.** One TMDB call returns the person and every film they acted in. It is checked, compressed and kept in memory for a day, so all pages of the filmography come from that one call. When a page lists films we don't have, only those are saved, so every card can link to a normal film page. Over the daily limits a film is still listed, without a link.

**Where to watch.** TMDB answers for all countries at once, so one call per film serves everybody for 12 hours. When TMDB can't be asked, the answer is 503, not an empty list: "we couldn't check" isn't "nowhere".

## 5. Rules for changing the code

- **Lock order: groups (lowest id first), then the user, then refresh tokens.** Taking them in another order can deadlock.
- **Never hold a database connection while waiting** for TMDB, a password hash or an upload. The pool is small.
- **Every route that returns someone's data goes through `privacy.py`.**
- **Never write the film counters from Python.** The triggers own them.
- **Pages of a list use cursors**, not page numbers.
- **Errors are always `{"detail": ...}`,** with a `code` when the website has to react to a specific case.
- **Migrations add before they remove.** The old API is still serving while a migration runs.
- **The API and the website deploy separately.** A new website can meet an old API for a few minutes, so change the API in ways old clients survive.

## 6. Decisions

| Choice | Why | What it costs |
|---|---|---|
| PostgreSQL for everything, including rate limits | One thing to run, transactions across all of it, free plan | A write per login attempt |
| Sync SQLAlchemy | Simpler to read and debug; FastAPI runs the routes in threads | At most 40 requests at a time per process |
| No Redis | Nothing needs it at this size | Caches aren't shared between copies |
| Actors and streaming services in memory, not in tables | They change often, and nothing of ours refers to them | Asked again after a restart; no "films we have with this actor" query |
| No job queue | Email and catalogue filling run as background tasks after the response | A restart can lose one; the person can ask for the email again |
| Own login instead of a provider | The point of the project is to learn it | Security is ours to maintain |
| Pictures served through the API | The bucket stays private | API traffic; browsers cache pictures for a day |
| Notifications are fetched, not pushed | No open connections on a free server | They can be a little late |
| Plain CSS with tokens | Full control over the look, no framework to learn | More CSS to write |

## 7. Known limits

Security has its own page: [SECURITY.md](SECURITY.md).

- Render's free server has 512 MB of memory. Password hashing and picture decoding are limited so they fit.
- A film's average and histogram include ratings from private accounts, as anonymous totals. On a film with very few ratings, someone could guess whose they are.
- Sign-up says when an email is already registered. Hiding that needs working email.
- Backups are started by hand and don't include profile pictures.

## 8. Not built yet

Recommendations, "films like this" based on taste, AI search (embeddings with pgvector), custom lists and moderation tools. Redis, a job queue and more servers come when measurements say they're needed.
