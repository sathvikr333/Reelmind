# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

ReelMind is a movie discovery/logging site (Letterboxd-style, own branding) built as a **learning project**: the owner is learning backend engineering. Roadmap and long-term design live in `docs/ROADMAP.md` and `docs/ARCHITECTURE.md`; the DB design is in `docs/schema-draft.md`.

Working style: project-based learning. For the backend, explain the concept first and offer the user the step to write (skeletons with blanks, hints, questions), then review. Write backend code only when the user asks for it; never jump straight to writing files. The frontend is mostly written by me. Commit/push only when asked. Do not add Claude attribution to commits/PRs (user wants only their name). After each feature, update the living study docs in `docs/notes/` (`ReelMind-Notes.html` and `ReelMind-Interview.html`; HTML, not PDF).

## Layout and state of the two halves

The frontend and backend are **separate apps** talking only over HTTP/JSON. Since Day 3 the frontend gets **all movie data from the API** (`src/api/movies.ts` → `src/api/client.ts` → FastAPI). Since Day 4 accounts are real and a signed-in user's watchlist is in Postgres (guests keep theirs in localStorage; merged on sign-in). Still mock/localStorage: reviews, reactions, analytics (roadmap Day 5).

- `backend/` — FastAPI + SQLAlchemy 2.0 (sync) + PostgreSQL 17 (local Windows service), migrations with Alembic.
  - `app/` is the real app: `config.py` (pydantic-settings reads `backend/.env`; `database_url` deliberately has no default), `database.py` (one engine, `SessionLocal`, `Base`, `get_db()` per-request session dependency), `models.py` (all 8 tables; `Movie.genres` is a viewonly `selectin` relationship through `movie_genres`), `schemas.py` (Pydantic response models, separate from the ORM models), `routers/` (one `APIRouter` per area: `movies`, `auth`, `me`; included in `main.py`), `main.py` (CORS for `http://localhost:5173` with `allow_credentials=True`, `/health` runs `SELECT 1`), `tmdb.py` (`TMDBClient` + `get_tmdb` dependency, None without a token), `catalog.py` (saving TMDB summaries/details), `security.py` (Argon2id hashing, JWT access tokens, refresh-token generation/hashing), `deps.py` (`get_current_user`).
  - Endpoints so far (`routers/movies.py`): `GET /movies` (sort whitelist `popular|top_rated|newest|upcoming` via `Literal` + dict, `q` title `ILIKE` with `%`/`_` escaped, `genre` via `EXISTS`, `year_from/year_to`, `min_rating`, `limit` 1–100 + `offset`, returns `{items,total,limit,offset}`, `Movie.id` as tiebreaker, `nulls_last`), `GET /movies/{id}` (404 if missing), `GET /movies/{id}/similar` (genre-overlap self-join), `GET /genres`. `top_rated` requires `vote_count >= 200`; `q` matches title, director and `top_cast` (GIN `pg_trgm` index on title). On the first page of a query not seen in 24 h (in-memory cache), `GET /movies` also calls TMDB search and saves the results as summaries, so every TMDB film is findable; `GET /movies/{id}` fetches full details once when `details_fetched_at` is NULL. TMDB failures degrade to local results.
  - Auth (`routers/auth.py`): `POST /auth/register|login|refresh|logout`, `GET /users/me`. Access token = JWT HS256, 15 min, in the response body (frontend keeps it in memory). Refresh token = random, in httpOnly cookie `rm_refresh` (SameSite=Lax, path `/auth`), stored only as a SHA-256 hash in `refresh_tokens`; rotated on every refresh; reuse of a revoked token after a 30 s grace revokes all the user's tokens. Same 401 message (and a dummy-hash check) for unknown email and wrong password. Watchlist (`routers/me.py`): `GET /me/watchlist`, idempotent `PUT`/`DELETE /me/watchlist/{movie_id}`, always filtered by the current user.
  - `migrations/` is the source of truth for the schema. `env.py` takes the URL from `app.config.settings` and `target_metadata` from `Base.metadata` (it imports `app.models`), so `alembic.ini` intentionally has no `sqlalchemy.url`.
  - `sql/schema.sql` is retired history: don't edit it or run it.
  - The old top-level `backend/main.py` is the Phase 0 in-memory review CRUD, kept until its routes are moved into `app/`. It has a known bug the user owns (`return updated.model_dump` missing `()`).
  - `backend/.env` (gitignored) holds `DATABASE_URL=postgresql+psycopg://...` with the user's real password. Never print, commit or ask for it. It also holds `TMDB_READ_TOKEN` and `JWT_SECRET` (required, no default; generate with `python -c "import secrets; print(secrets.token_urlsafe(64))"`). `COOKIE_SECURE` must be true in production.
  - `tests/`: pytest against a separate `reelmind_test` database on the same server (created automatically by `conftest.py`, with `pg_trgm`; tables via `Base.metadata.create_all`), one rolled-back transaction per test, `app.dependency_overrides[get_db]` and `[get_tmdb]` (default None; `FakeTMDB` for fallback tests, so tests never call the real TMDB), `add_movie()` factory in `test_movies.py`. Never point tests at the real DB.
  - `scripts/seed_tmdb.py` fills movies/genres/movie_genres from TMDB using `TMDB_READ_TOKEN` (Bearer header, never a URL param). Runtime, `vote_count`, the full `release_date`, tagline, director, `top_cast` (Postgres ARRAY) and `trailer_key` come from the per-movie details endpoint with `append_to_response=credits,videos`; `vote_average` is stored as NULL when there are no votes. Each run also refreshes every film already in the DB. This network has intermittent TLS resets to TMDB (`WinError 10054`), so TMDB calls must retry.
  - Planned next (Day 5): reviews, ratings, likes and diary in the DB, real analytics; login rate limiting. `uvicorn --reload` sometimes misses NEW files on Windows: restart it and check `/docs`.
- `frontend/` — React 19 + TypeScript + Vite (see below). Fully built UI running on mock data.

## Commands

Backend (run from `backend/`, venv at `backend/.venv`):
```powershell
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
uvicorn app.main:app --reload  # http://127.0.0.1:8000, Swagger at /docs, /health checks the DB
                               # (--reload doesn't watch .env: restart after editing it)

alembic upgrade head                                  # apply migrations
alembic revision --autogenerate -m "describe change"  # after changing app/models.py; read the file before applying
alembic downgrade -1                                  # undo the last migration
alembic current                                       # show the DB's migration version
alembic check                                         # confirm models and DB match (autogenerate misses CHECK constraints: add them by hand)

python -m pytest                                      # all tests (uses the reelmind_test DB, never the real one)
python -m pytest tests/test_movies.py -k search       # one file / tests whose name matches

python -m scripts.seed_tmdb [--pages N]               # load popular films from TMDB (20/page, default 50); safe to re-run (upserts on tmdb_id)
```
No backend linter is configured yet. `psql` is not on PATH: use `"C:\Program Files\PostgreSQL\17\bin\psql.exe" -U postgres -d reelmind`.

Frontend (run from `frontend/`):
```powershell
npm run dev      # Vite dev server
npm run build    # tsc -b && vite build (type-check + build)
npm run lint     # oxlint (config: .oxlintrc.json)
```
No frontend test runner is configured.

## Frontend architecture

- **API seam:** `src/api/*.ts` (movies, reviews, auth, analytics, images) is the *only* place components get data. `movies.ts`, `auth.ts` and `watchlist.ts` call FastAPI through `client.ts` (`apiRequest`/`apiGet`, `ApiError`; base URL `VITE_API_URL`, default `http://localhost:8000`, see `frontend/.env.example`; `credentials: 'include'`; access token held in module memory, one shared refresh + single retry on 401) and convert snake_case JSON with `toMovie()`. Never store tokens in localStorage (`reelmind.hasSession` is only a non-secret hint). `reviews.ts` and `analytics.ts` still read `src/data/mock*.ts` behind a fake 400ms delay (`respond()`); swap their bodies for `fetch()` as endpoints land, without changing components.
- **`Movie` type allows missing data** (`runtimeMinutes`, `tmdbRating`, images, `releaseDate`, `director`, `trailerKey` are `| null`): use the helpers in `src/utils/format.ts` (`formatRating`, `formatRuntime`, `releaseYear`, `joinMeta`) and leave missing parts out rather than showing fake values. Real data needs the backend running: open `http://localhost:5173` (not 127.0.0.1, CORS).
- **Routing:** `App.tsx` — `AppShell` is a layout route (sidebar + topbar) wrapping pages in `src/pages/`. Wrapped in `MotionConfig reducedMotion="user"`, `AuthProvider`, `WatchlistProvider`.
- **State:** React context in `src/context/` (auth, watchlist) with the context object in a separate `*Context.ts` file from its provider; generic hooks in `src/hooks/` (`useAsync` for loading/error around api calls, `useLocalStorage`, `useSearchFilters`, etc.).
- **Styling:** plain CSS, one `.css` file beside each component; design tokens in `src/styles/tokens.css`, globals in `global.css`. No CSS framework. Animation via the `motion` package.
- **Quality bar:** professional, distinctive, not generic "AI-looking" UI, with subtle 2.5D/3D motion (e.g. `Tilt`). There is intentionally **no Groups page**.
- Components live in `src/components/<Name>/<Name>.tsx` + `.css`.
