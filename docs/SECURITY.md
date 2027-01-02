# Security

How ReelMind protects accounts and data. The code is the reference; each point names where to look. To report a problem, open a private security advisory on GitHub (Security → Report a vulnerability) instead of a public issue.

## Accounts and sessions

- Passwords are hashed with **Argon2id**. An unknown email and a wrong password take equally long and get the same answer (`app/security.py`, `routers/auth.py`).
- The access token lives 15 minutes, in memory only. The refresh token is an httpOnly, SameSite cookie; the database holds only its SHA-256 hash, and each use replaces it. A used token that comes back later ends every session of that person (`app/sessions.py`).
- Limits apply to wrong passwords, successful sign-ins, sign-ups and token renewals, per account and per address. They are checked **before** the expensive password hash. Accounts are never locked, because anyone who knew your email could then keep you out.
- A person can have at most 20 sessions, see them and end any of them. Changing the password ends the others.
- **Two-factor sign-in** is optional. The app's secret is stored encrypted, with a key that isn't in the database, and recovery codes only as hashes. A code can't be used twice. Switching it off, or making new recovery codes, needs the password and a code (`app/two_factor.py`).
- Signing out asks first. If the server can't be reached, the website ends the session as soon as it can.

## Who can see what

- One module holds the privacy rules, as SQL conditions (`app/privacy.py`). Private things answer "not found" to outsiders.
- PostgreSQL checks the same rules again with **row-level security**: ordinary requests run as a role that sees only what this person may see, and can't read password hashes, sessions or two-factor secrets (`app/rls.py`). The routes for signing in, passwords and two-factor need those, so they run without it.
- Changes are always tied to the signed-in user's own rows. Tests try every role and every privacy level against every section.

## Input and output

- Every request is validated by a schema, and every query uses bound parameters.
- Names lose invisible and direction-changing characters, so one person can't imitate another.
- Uploaded pictures are decoded, checked for size first, and rebuilt as WebP. The original file is never stored or served.
- What TMDB sends is checked before use: ids, dates, numbers, image paths and links. A "where to watch" link is built from our own list of addresses and an id that must match an exact pattern, because anyone can edit Wikidata. The website checks the host again (`app/watch_links.py`, `app/watch_providers.py`, `app/people_info.py`).
- React escapes all text; the app never inserts raw HTML.

## Outside services and cost

- The TMDB key stays on the server.
- Visitors can cause TMDB calls and add films to the catalogue, so both have limits per address and in total, and the catalogue has a maximum size. Over a limit, the site shows what it already has.
- After several failures in a row, the API leaves an outside service alone for a while. Every call has a time limit and a size limit, so a slow answer can't hold the server (`app/breaker.py`).
- One address can make 600 requests a minute over all routes (`app/throttle.py`). This is counted per server, in memory.

## Deployment

- A Content Security Policy, HSTS, no framing and no MIME sniffing (`frontend/vercel.json`).
- The API refuses to start with a short signing secret, a wildcard CORS origin, or a remote database without encryption (`app/config.py`).
- Secrets live in the hosting providers' settings. Logs leave out passwords, tokens and email addresses. Traces also leave out search text and visitors' addresses.
- `/metrics` answers "not found" without its token.
- Queued jobs hold ids only. The link in a reset email is made when the email is sent, and only its hash is stored.
- Nightly backups are encrypted before they leave the machine that made them, and use a bucket and key of their own. The repository and its logs are public, so nothing about the data is printed there.
- Every package version is pinned, updated monthly, and checked weekly for known vulnerabilities.
- Error reports leave out addresses, cookies, request contents and the values of variables (`app/error_tracking.py`).
- Staging has its own database and secrets, and a preview of a pull request can't reach the live API (`frontend/middleware.ts`).
- API answers are marked `no-store`, except public film lists for guests.
- Nothing receives webhooks yet. The first one must check its sender's signature before doing anything else.

## Known limits

- Sign-up says when an email is already registered. Hiding that needs working email.
- After signing out one device, its access token works for up to 15 more minutes. "Sign out everywhere" is immediate.
- If the answer to a session renewal gets lost and the website doesn't try again within 30 seconds, the next try looks like a stolen token and signs that person out everywhere. That is the price of noticing real theft.
- Someone who knows your password can use up the code tries, 10 in 15 minutes and 30 a day. Codes from your app then don't work for up to a day, but a recovery code does. You get an email after 5 wrong codes, if email is on and your address is confirmed.
- Something you deleted stays in the database for up to a day, for undo.
- There is no site-wide moderator: removing a review or a group means editing the database.
- Limits count in fixed windows, so a short burst at the edge of two windows can reach twice the limit.
