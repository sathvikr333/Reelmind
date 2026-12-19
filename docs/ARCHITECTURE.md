# ReelMind Architecture

This document describes where ReelMind is heading and why. We build it one piece at a time, following [ROADMAP.md](ROADMAP.md). Nothing here gets installed until a phase actually needs it.

## 1. What ReelMind does

| Area | Features | When |
|---|---|---|
| Discovery | Browse and search movies, filter by genre and year, movie detail pages | **1-week MVP** |
| Ratings and reviews | Rate (1–10, shown as stars) and review movies, see other people's reviews | **1-week MVP** |
| Personal | Accounts, watchlist, watched diary | **1-week MVP** |
| Analytics | Films watched, watch time, top genres, films per month and year, rating distribution | **1-week MVP** |
| Lists and likes | Custom lists, likes on reviews | MVP stretch |
| Social | Follow users, groups, activity feed | After the MVP |
| Recommendations | "Because you liked X", "users like you also liked", trending | After the MVP (simple SQL version is a stretch goal) |
| AI | Natural-language search ("a slow sci-fi film about loneliness"), review summaries | After the MVP |

The 1-week MVP uses only part of the diagram below: the React frontend, FastAPI, PostgreSQL and TMDB. See [ROADMAP.md](ROADMAP.md).

### MVP shape

```text
React + TypeScript (Vite)  --HTTP/JSON + JWT-->  FastAPI  --SQL-->  PostgreSQL
   frontend/  (deployed to Vercel/Netlify)       backend/           (Render/Railway)
        |                                            |
        +--- poster/backdrop images <--- TMDB image CDN      TMDB API ---> seed script
```

- The frontend and backend are **separate apps** that talk only over HTTP. The backend must allow the frontend's origin (CORS).
- Look and feel: dark and cinematic, with a hero banner, horizontal poster rows and hover cards. ReelMind has its own name, logo and colours.

## 2. Current state (Phase 0)

```text
Browser / Swagger UI  --->  FastAPI (main.py)  --->  Python dict in memory
                                                     (lost on restart)
```

There's one file, no database and no users. That's intentional.

## 3. Target architecture (end state)

```text
                        +------------------------+
                        |  Frontend (React + TS) |
                        +-----------+------------+
                                    | HTTPS (JSON)
                        +-----------v------------+
                        |   Nginx (reverse proxy |
                        |    + load balancer)    |
                        +-----------+------------+
                                    |
              +---------------------+---------------------+
              |                                           |
     +--------v---------+                       +---------v--------+
     | FastAPI instance |   ...  (stateless,    | FastAPI instance |
     |  (API server)    |    many copies)       |  (API server)    |
     +---+---------+----+                       +----+--------+----+
         |         |                                 |        |
         |         +-----------------+---------------+        |
         |                           |                        |
+--------v---------------+   +-------v--------+        +------v------+
| PostgreSQL             |   | Redis          |        | External    |
| - all core data        |   | - cache        |        | - TMDB API  |
| - full-text search     |   | - rate limits  |        | - LLM API   |
| - pgvector (embeddings)|   | - job queue    |        +-------------+
+--------^---------------+   +-------+--------+
         |                           |
         |                   +-------v--------+
         +-------------------+ Worker         |
                             | (Celery / ARQ) |
                             | - movie import |
                             | - recompute    |
                             |   recs         |
                             | - embeddings   |
                             +----------------+
```

**Why this shape:**

- **The API servers are stateless.** They keep nothing in memory between requests; all state lives in Postgres or Redis. That's why we can run many copies behind Nginx. (Your current in-memory `reviews` dict breaks this rule. Phase 1 fixes that.)
- **Postgres is the single source of truth.** ReelMind's data is highly relational (users ↔ ratings ↔ movies ↔ groups). pgvector lets us store AI embeddings in the same database instead of running a separate vector database.
- **Slow work goes to a worker.** A request should finish in milliseconds. Importing 10,000 movies or retraining recommendations takes minutes, so the API puts a job on a queue and the worker does it.
- **Redis is the shared fast memory.** It holds caching, rate-limit counters and the job queue, and every API instance sees the same data.

## 4. Inside the backend: layers

When `main.py` grows (Phase 2), we split it into layers. Each layer has one job and only calls the layer below it.

```text
HTTP request
    |
    v
routers/     "Which URL and method? Parse input, return output."    (FastAPI)
    |
    v
services/    "What are the business rules?"                       (plain Python)
    |        e.g. a user can't review the same movie twice
    v
db / models  "How is it stored and fetched?"                      (SQLAlchemy)
    |
    v
PostgreSQL
```

There are two kinds of "model". Beginners often mix them up:

| | Pydantic **schemas** | SQLAlchemy **models** |
|---|---|---|
| Represents | The shape of API input and output (JSON) | A database table |
| Example | `ReviewCreate`, `ReviewOut` | `Review` table |
| Why separate | The API shouldn't expose everything the database stores, such as `password_hash` | |

### Target folder structure

```text
backend/
├── app/
│   ├── main.py            # creates the app, includes routers
│   ├── config.py          # settings from environment variables
│   ├── database.py        # engine and session setup
│   ├── models/            # SQLAlchemy tables
│   ├── schemas/           # Pydantic request/response shapes
│   ├── routers/           # endpoints: movies, reviews, auth, users...
│   ├── services/          # business logic
│   ├── workers/           # background jobs (Phase 6)
│   └── ml/                # recommendation and embedding code (Phase 6+)
├── migrations/            # Alembic
├── tests/
├── requirements.txt
└── Dockerfile             # Phase 5

frontend/                  # React + TypeScript (Vite), MVP
├── src/
│   ├── api/               # functions that call the backend
│   ├── components/        # poster card, row, hero, star rating...
│   ├── pages/             # home, browse, movie, login, my list, profile
│   └── styles/            # design system: colours, type, spacing
└── package.json
```

## 5. Data model (draft)

These are the main **entities** and how they relate. You'll design the exact columns, keys and constraints yourself in Phase 1 and later phases. That's part of the learning.

```text
MVP:
User ──< Rating      >── Movie >──< Genre
User ──< Review      >── Movie
User ──< WatchlistItem >── Movie
User ──< DiaryEntry  >── Movie       (a "watched on <date>" log)

Later:
User ──< Follow >── User             (users follow users)
User ──< GroupMember >── Group
User ──< List ──< ListItem >── Movie (custom lists, stretch)
RefreshToken >── User
MovieEmbedding ── Movie              (AI search)
```

`A ──< B` means "one A has many B".

Questions you'll answer on Day 1:
- Are Rating, Review and DiaryEntry really separate tables, or could some be one? What are the trade-offs?
- What uniquely identifies a rating? Can a user rate the same movie twice?
- Movie ↔ Genre is many-to-many. How do you store that in tables?
- What should happen to a user's reviews when the user deletes their account?

## 6. Key request flows

**Submit a review (Phase 3+)**
1. The client sends `POST /reviews` with a JWT in the `Authorization` header.
2. The router checks the token, which gives us the user, and validates the body with Pydantic.
3. The service checks the business rules (movie exists, no duplicate review).
4. The database inserts the row in a transaction; constraints are the last line of defence.
5. The API returns `201` with the created review.

**Get recommendations (Phase 6+)**
1. The client sends `GET /recommendations`.
2. The API checks Redis. If the answer is cached, it returns immediately.
3. If not, it reads the user's precomputed recommendations from Postgres, caches them in Redis and returns them.
4. Separately, the worker recomputes recommendations on a schedule or when the user rates enough new movies.

## 7. Cross-cutting concerns

| Concern | Approach | Arrives in |
|---|---|---|
| Configuration and secrets | Environment variables via `pydantic-settings`, `.env` file never committed | Phase 1 |
| Errors | Consistent `HTTPException` responses with correct status codes | Phase 0 → 2 |
| Testing | pytest + TestClient, against a separate test database | Phase 2 |
| Code quality | ruff (lint and format) | Phase 2 |
| Auth | Argon2 password hashes, short-lived JWT access tokens, refresh tokens stored in the database | Phase 3 |
| Authorization | Users can only edit or delete their own data | Phase 3 |
| Security | Input validation, no secrets in code, OWASP Top 10 review at the end of each phase | Every phase |
| Logging and monitoring | Structured logs → Sentry → Prometheus + Grafana | Phases 5–8 |

## 8. Tech stack decisions

| Layer | Choice | Why |
|---|---|---|
| Language | Python 3.11+ | You know it, and it's the strongest choice for AI/ML |
| Framework | FastAPI + Pydantic v2 | Modern, validates input, generates docs automatically |
| Database | PostgreSQL | Relational data, constraints, transactions, full-text search, pgvector |
| Data access | Raw SQL first, then SQLAlchemy 2.0 + Alembic | Understand the SQL before letting an ORM write it |
| Passwords | Argon2 | Current OWASP recommendation |
| Auth | JWT access tokens + refresh tokens in the database | Fast checks, and logins can still be revoked |
| Cache, rate limits, queue | Redis | Fast and shared across instances |
| Background jobs | Celery or ARQ (decided in Phase 6) | Keeps slow work out of requests |
| Movie data | TMDB API + MovieLens | Metadata and posters, plus real ratings to solve cold start |
| Recommendations | pandas, scikit-learn, then implicit/surprise | Content-based and collaborative filtering |
| AI | Sentence embeddings + pgvector, an LLM API | Semantic search without another database |
| Testing and quality | pytest, ruff, optionally mypy | Industry standard |
| Containers and CI | Docker Compose, GitHub Actions | Same setup everywhere; tests run on every push |
| Deployment | Render / Railway / Fly.io, later a VPS with Nginx | Start simple, then learn what those platforms hide |
| Frontend | React + TypeScript (Vite), built by Claude during the MVP; frontend deployed to Vercel or Netlify | Polished, cinematic UI while your learning time stays on the backend |
