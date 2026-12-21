# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

ReelMind is a movie discovery/logging site (Letterboxd-style, own branding) built as a **learning project**: the owner is learning backend engineering. Roadmap and long-term design live in `docs/ROADMAP.md` and `docs/ARCHITECTURE.md`; the DB design is in `docs/schema-draft.md`.

Working style: explain first, the user types the backend code and I review it (no whole backend modules unprompted); frontend is mostly written by me. Commit/push only when asked. Do not add Claude attribution to commits/PRs (user wants only their name). After each feature, update the living study docs in `docs/notes/` (`ReelMind-Notes.html` and `ReelMind-Interview.html`; HTML, not PDF).

## Layout and state of the two halves

The frontend and backend are **separate apps** talking only over HTTP/JSON (CORS needed when connected). They are **not connected yet**.

- `backend/` — FastAPI. `main.py` is a single file with in-memory dicts (no DB): demo endpoints plus review CRUD with Pydantic validation (rating 1–10). `sql/schema.sql` holds the finished MVP Postgres schema (users, movies, genres, movie_genres, ratings, reviews, watchlist, diary) but nothing uses it yet. Planned stack: Postgres, raw SQL then SQLAlchemy, Argon2, JWT + refresh tokens.
- `frontend/` — React 19 + TypeScript + Vite (see below). Fully built UI running on mock data.

## Commands

Backend (run from `backend/`, venv at `backend/.venv`):
```powershell
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
uvicorn main:app --reload      # http://127.0.0.1:8000, Swagger at /docs
```
No backend tests or linter are configured.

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
