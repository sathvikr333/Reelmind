# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

ReelMind is a movie discovery/logging site (Letterboxd-style, own branding) built as a **learning project**: the owner is learning backend engineering. Roadmap and long-term design live in `docs/ROADMAP.md` and `docs/ARCHITECTURE.md`; the DB design is in `docs/schema-draft.md`.

Working style: project-based learning. For the backend, explain the concept first and offer the user the step to write (skeletons with blanks, hints, questions), then review. Write backend code only when the user asks for it; never jump straight to writing files. The frontend is mostly written by me. Commit/push only when asked. Do not add Claude attribution to commits/PRs (user wants only their name). After each feature, update the living study docs in `docs/notes/` (`ReelMind-Notes.html` and `ReelMind-Interview.html`; HTML, not PDF).

## Layout and state of the two halves

The frontend and backend are **separate apps** talking only over HTTP/JSON. The backend is connected to Postgres, but the frontend is **not connected to the backend yet** (roadmap Day 3).

- `backend/` — FastAPI + SQLAlchemy 2.0 (sync) + PostgreSQL 17 (local Windows service), migrations with Alembic.
  - `app/` is the real app: `config.py` (pydantic-settings reads `backend/.env`; `database_url` deliberately has no default), `database.py` (one engine, `SessionLocal`, `Base`, `get_db()` per-request session dependency), `models.py` (all 8 tables), `main.py` (CORS for `http://localhost:5173`, `/health` runs `SELECT 1`). No business endpoints yet.
  - `migrations/` is the source of truth for the schema. `env.py` takes the URL from `app.config.settings` and `target_metadata` from `Base.metadata` (it imports `app.models`), so `alembic.ini` intentionally has no `sqlalchemy.url`.
  - `sql/schema.sql` is retired history: don't edit it or run it.
  - The old top-level `backend/main.py` is the Phase 0 in-memory review CRUD, kept until its routes are moved into `app/`. It has a known bug the user owns (`return updated.model_dump` missing `()`).
  - `backend/.env` (gitignored) holds `DATABASE_URL=postgresql+psycopg://...` with the user's real password. Never print, commit or ask for it. Future secrets (TMDB key, JWT secret) go there too.
  - `scripts/seed_tmdb.py` fills movies/genres/movie_genres from TMDB using `TMDB_READ_TOKEN` (Bearer header, never a URL param). Runtime only comes from the per-movie details endpoint. This network has intermittent TLS resets to TMDB (`WinError 10054`), so TMDB calls must retry.
  - Planned next: movie endpoints (Day 3), then auth (Argon2, JWT + refresh tokens).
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

python -m scripts.seed_tmdb [--pages N]               # load popular films from TMDB (20/page, default 50); safe to re-run (upserts on tmdb_id)
```
No backend tests or linter are configured yet (pytest is planned for Day 3). `psql` is not on PATH: use `"C:\Program Files\PostgreSQL\17\bin\psql.exe" -U postgres -d reelmind`.

Frontend (run from `frontend/`):
```powershell
npm run dev      # Vite dev server
npm run build    # tsc -b && vite build (type-check + build)
npm run lint     # oxlint (config: .oxlintrc.json)
```
No frontend test runner is configured.

## Frontend architecture

- **API seam:** `src/api/*.ts` (movies, reviews, auth, analytics, images) is the *only* place components get data. Each function currently reads `src/data/mock*.ts` behind a fake 400ms delay (`respond()`), so loading states are real. When FastAPI endpoints exist, replace function bodies with `fetch()`; components should not change. Keep this contract when adding data access.
- **Routing:** `App.tsx` — `AppShell` is a layout route (sidebar + topbar) wrapping pages in `src/pages/`. Wrapped in `MotionConfig reducedMotion="user"`, `AuthProvider`, `WatchlistProvider`.
- **State:** React context in `src/context/` (auth, watchlist) with the context object in a separate `*Context.ts` file from its provider; generic hooks in `src/hooks/` (`useAsync` for loading/error around api calls, `useLocalStorage`, `useSearchFilters`, etc.).
- **Styling:** plain CSS, one `.css` file beside each component; design tokens in `src/styles/tokens.css`, globals in `global.css`. No CSS framework. Animation via the `motion` package.
- **Quality bar:** professional, distinctive, not generic "AI-looking" UI, with subtle 2.5D/3D motion (e.g. `Tilt`). There is intentionally **no Groups page**.
- Components live in `src/components/<Name>/<Name>.tsx` + `.css`.
