# Security

How ReelMind protects accounts and data. The code is the reference; each point names where to look. To report a problem, open a private security advisory on GitHub (Security → Report a vulnerability) instead of a public issue.

## Accounts and sessions

- Passwords are hashed with **Argon2id**. An unknown email and a wrong password take equally long and get the same answer (`app/security.py`, `routers/auth.py`).
- The access token lives 15 minutes, in memory only. The refresh token is an httpOnly, SameSite cookie; the database holds only its SHA-256 hash, and each use replaces it. A used token that comes back later ends every session of that person (`app/sessions.py`).
- Limits apply to wrong passwords, successful sign-ins, sign-ups and token renewals, per account and per address. They are checked **before** the expensive password hash. Accounts are never locked, because anyone who knew your email could then keep you out.
- A person can have at most 20 sessions, see them and end any of them. Changing the password ends the others.
- Signing out asks first. If the server can't be reached, the website ends the session as soon as it can.

## Who can see what

- One module holds the privacy rules, as SQL conditions (`app/privacy.py`). Private things answer "not found" to outsiders.
- Changes are always tied to the signed-in user's own rows. Tests try every role and every privacy level against every section.

## Input and output

- Every request is validated by a schema, and every query uses bound parameters.
- Names lose invisible and direction-changing characters, so one person can't imitate another.
- Uploaded pictures are decoded, checked for size first, and rebuilt as WebP. The original file is never stored or served.
- What TMDB sends is checked before use: ids, dates, numbers, image paths and links. A "where to watch" link must be https on themoviedb.org, or it is dropped (`app/watch_providers.py`, `app/people_info.py`).
- React escapes all text; the app never inserts raw HTML.

## Outside services and cost

- The TMDB key stays on the server.
- Visitors can cause TMDB calls and add films to the catalogue, so both have limits per address and in total, and the catalogue has a maximum size. Over a limit, the site shows what it already has.
- After several TMDB failures in a row, the API stops asking for a minute.

## Deployment

- A Content Security Policy, HSTS, no framing and no MIME sniffing (`frontend/vercel.json`).
- The API refuses to start with a short signing secret, a wildcard CORS origin, or a remote database without encryption (`app/config.py`).
- Secrets live in the hosting providers' settings. Logs leave out passwords, tokens and email addresses.
- Every package version is pinned.

## Known limits

- Sign-up says when an email is already registered. Hiding that needs working email.
- After signing out one device, its access token works for up to 15 more minutes. "Sign out everywhere" is immediate.
- Limits count in fixed windows, so a short burst at the edge of two windows can reach twice the limit.
