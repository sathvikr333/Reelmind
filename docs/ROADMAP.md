# ReelMind Roadmap — 1-Week MVP

**Time budget:** 7 days × 6 hours of your time ≈ 42 hours
**Goal:** A multi-user movie-logging website with a dark, cinematic look: hero banners, poster rows, hover cards. It has features like Letterboxd's, but its own design and brand, not a copy of Netflix or Letterboxd.

**How we work: together, one feature at a time.** Nobody owns a half; we build every feature together, start to finish:

```text
design it together → backend API → frontend screen → test it in the browser → commit
```

| | Backend (FastAPI + PostgreSQL) | Frontend (React + TypeScript) |
|---|---|---|
| Who types | **You.** I explain first and review after. | **Mostly me**, while you're new to JavaScript. You write small pieces, such as a card or a button. |
| Who decides | You make the design calls; I ask questions and point out trade-offs. | You decide how it looks and behaves; I explain every file as we go. |

The hours below are an estimate of how long the backend and frontend parts of each day take.

See [ARCHITECTURE.md](ARCHITECTURE.md) for the long-term design.

---

## MVP scope

| Feature | What it means |
|---|---|
| **Multiple users** | Every user has their own account, watchlist, diary, ratings and reviews; everyone sees each other's reviews and profiles; users can only change their own data |
| **Movie catalogue** | A few thousand popular movies from TMDB: title, year, genres, runtime, overview, poster and backdrop images |
| **Browse and search** | Home page with a hero banner and poster rows; search by title; filter by genre and year; sort; pagination |
| **Movie page** | Backdrop, poster, details, average rating, reviews |
| **Accounts** | Register and log in with JWT; profile page |
| **Ratings** | 1–10 (shown as 0.5–5 stars in the UI); one rating per user per movie, which can be changed |
| **Reviews** | Write, edit and delete your own; read everyone's |
| **Watchlist** | "My List": add and remove movies |
| **Watched / diary** | Log a watch with a date |
| **Analytics** | Films watched, watch time, top genres, films per month and year, rating distribution, average rating |

**Cut for this week:** follows, groups, activity feed, refresh tokens, Redis, workers, ML recommendations, AI search, Nginx, monitoring. See "After the week".

**Stretch goals, only if ahead:** custom lists, likes on reviews, "top-rated in your favourite genres" recommendations.

---

## Daily rules
- **Commit at least at the end of every day**, and after each working feature.
- **Write tests as you go** from Day 3: 1–2 per feature.
- **When a day runs over, cut from the cut list straight away.** There's no spare time in this week.
- **End each day with 10 minutes of notes** on what you learned (kept privately, outside the repo).

---

## Day 1 — Foundations and database design

**Backend: you write, I review**

| Time | Task |
|---|---|
| 1h | Phase 0 fixes in `main.py`: PUT ID mismatch, POST overwriting, rating validation, add DELETE. Commit. |
| 0.5h | Install PostgreSQL, create the `reelmind` database |
| 2h | SQL by hand in `psql`: `CREATE TABLE`, `INSERT`, `SELECT`, `JOIN`, `GROUP BY`, primary and foreign keys |
| 2h | **Design the full MVP schema on paper:** users, movies, genres, ratings, reviews, watchlist, diary. I review it. |
| 0.5h | Frontend together: how a React app is structured |

**Frontend: together (I write most of it, you steer and write small pieces):** Set up `frontend/` with Vite, React and TypeScript. Build the design system (colours, type, spacing), the layout, the navbar and a home page using placeholder data.

**Design questions:**
- Are a rating, a review and a diary entry one table or several?
- How does the **database** stop a user from rating the same movie twice?
- Movies ↔ genres is many-to-many. How do you store that?
- Analytics needs watch dates, runtimes and genres. Does your schema have them?

**Done when:** The schema is agreed, and the site's look is in place with placeholder data.

---

## Day 2 — Database, ORM and movie data

**Backend: you write, I review**

| Time | Task |
|---|---|
| 1h | Read the `app/` structure I scaffold (config, database setup, CORS) and ask questions |
| 2h | SQLAlchemy models for your schema |
| 1h | Alembic: the first migration creates all tables |
| 2h | TMDB seed script with `httpx`: popular movies, genres, and **each movie's details** (runtime, poster path, backdrop path) |

**Frontend: together (I write most of it, you steer and write small pieces):** Scaffold `app/` and connect the frontend to the API (API client, environment config).

**Done when:** At least 1,000 movies with posters and runtimes are in Postgres.

---

## Day 3 — Browse, search, movie page

**Backend: you write, I review**

| Time | Task |
|---|---|
| 2h | `GET /movies`: pagination, genre and year filters, sorting (popular, top rated, newest) |
| 1h | `GET /movies/{id}` with genres |
| 1h | `GET /movies/search?q=` using `ILIKE` |
| 1.5h | Set up pytest with a test database; tests for the movie endpoints |
| 0.5h | Frontend together: fetching data, loading states |

**Frontend: together (I write most of it, you steer and write small pieces):** Home page with a hero banner and poster rows (popular, top rated, by genre), browse and search page, movie page with backdrop.

**Done when:** The website shows real movies, and search works.

---

## Day 4 — Accounts and My List

**Backend: you write, I review**

| Time | Task |
|---|---|
| 0.75h | Concepts: hashing vs encryption, how a JWT works, authentication vs authorization |
| 1.25h | `POST /auth/register` with Argon2 and duplicate checks |
| 1.5h | `POST /auth/login` returning a JWT; `get_current_user`; `GET /users/me` |
| 1.5h | Watchlist: add, remove, list |
| 0.5h | Tests: register, log in, 401 without a token |
| 0.5h | Frontend together: where the token is stored and the security trade-offs |

**Frontend: together (I write most of it, you steer and write small pieces):** Login and register screens, logged-in state, an add-to-list button on cards, the My List page.

**Done when:** Two different users can log in and each has their own list.

---

## Day 5 — Ratings and reviews

**Backend: you write, I review**

| Time | Task |
|---|---|
| 1.5h | Rate a movie: create or update, validate whole numbers 1–10, delete |
| 2h | Reviews: create, edit and delete your own (403 for anyone else's); list a movie's reviews with pagination |
| 1h | Average rating and rating count on movies (`AVG`, `COUNT`) |
| 1h | Tests, including "user B can't edit user A's review" |
| 0.5h | Frontend together: forms and updating the page after a change |

**Frontend: together (I write most of it, you steer and write small pieces):** Star rating control, review editor, list of reviews on the movie page, average rating badges.

**Done when:** Two users can rate and review the same movie, and the average is correct.

---

## Day 6 — Diary, profile and analytics

**Backend: you write, I review**

| Time | Task |
|---|---|
| 1.5h | Diary: log a watch with a date, list newest first; `GET /users/{username}` |
| 3h | **Analytics** at `GET /users/{username}/stats`: films watched, watch time, top genres, per month and year, rating distribution, average rating |
| 1h | Security check: validation, error messages, no secrets in git, `.env.example` |
| 0.5h | Frontend together: charts |

**Frontend: together (I write most of it, you steer and write small pieces):** "Log a watch" dialog, profile page, diary timeline, analytics dashboard with charts.

**Analytics questions:** Does a rewatch count twice? Does a movie with three genres count for each? Are stats public?

**Done when:** A test user's stats match the numbers you worked out by hand.

---

## Day 7 — Deploy and present

**Backend: you write, I review**

| Time | Task |
|---|---|
| 2h | Deploy the backend and Postgres to Render or Railway; run migrations and the seed script there |
| 1.5h | Fill in the test gaps, run ruff, clean up |
| 1.5h | README: features, screenshots, architecture, how to run, what you learned |
| 1h | Demo walkthrough |

**Frontend: together (I write most of it, you steer and write small pieces):** Deploy the frontend to Vercel or Netlify. Polish: mobile layout, loading placeholders, empty states, the TMDB attribution required by its terms.

**Done when:** Anyone can open the live website and use every feature.

---

## If you fall behind

Cut in this order:
1. Stretch goals
2. Advanced analytics: per month and year, rating distribution (keep films watched, watch time and top genres)
3. Diary dates on the UI (keep logging watches)
4. Deployment, as long as it runs locally and the README explains how to run it

**Never cut:** multi-user support, tests for auth and authorization, input validation, or understanding your own backend code.

---

## After the week

### Done: hardening and the social platform (Day 8 onwards)

Deployed.

- **Fixes from an architecture audit:** guest watchlists are never lost, an outage no longer signs people out, quick clicks can't arrive out of order, slow calls no longer hold database connections, login limits can't be dodged with a fake address.
- **Running it safely:** request IDs, structured logs, consistent errors, backup and restore scripts, pinned packages, a check that models and migrations match, a content security policy.
- **Accounts:** change password, sessions, delete account, email verification and password reset (these two need an email provider).
- **Social:** connections, blocking, groups with shared films, votes and a feed, notifications.
- **Settings:** privacy, account and security, notifications, app preferences, profile pictures.
- **Frontend tests** with Vitest.

### Done: profiles, watching and actors (Day 9)

- **Profile sections:** ratings, reviews and watchlist on every profile, and a changeable username.
- **Where to watch**, per country.
- **Cast photos and actor pages** with complete filmographies.
- **Security review** with fixes and tests ([SECURITY.md](SECURITY.md)).
- Signing out asks first.

### Built, not deployed yet: a calmer interface and production readiness (Day 10)

- **Interface:** the actor page's film grid fixed, a sidebar that opens when you point at it, one search box with its filters inside, rounder buttons.
- **Watch buttons** that open the film on the streaming service.
- **Speed:** cached film lists (Redis is optional), indexes for browsing and search, skeletons, quicker page changes.
- **Reliability:** a job queue for emails, idempotency keys, circuit breakers, nightly encrypted backups, a release check with automatic rollback.
- **Accounts:** two-factor sign-in, and row-level security in the database as a second lock.
- **Everyday use:** a light theme, short messages after an action, undo for deletes, clearer form errors.
- **Releases:** feature flags, a staging copy of the site, monthly dependency updates.
- **Monitoring:** response times (p95), error tracking and tracing. How to switch things on: [OPERATIONS.md](OPERATIONS.md).

### Next

1. Deploy Day 10, then switch on backups, the release check and two-factor sign-in. Set up staging.
2. Turn on email, then profile picture storage.
3. Ways to report people and groups, before inviting many strangers.
4. Custom lists, likes on reviews.
5. Recommendations with MovieLens: content-based and collaborative filtering.
6. AI: embeddings with pgvector, LLM features.
7. Scale, once measurements ask for it: a second server with a shared cache, load testing.
