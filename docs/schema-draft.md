# ReelMind MVP schema (draft)

> **Historical.** This is the Day 1 draft, kept to show how the design started. The real schema is in `backend/migrations/`, and [ARCHITECTURE.md](ARCHITECTURE.md) describes it.

Written from the Day 1 decisions:
- rating, review, watchlist and diary are separate tables
- one rating / review / watchlist entry per user per movie (`UNIQUE (user_id, movie_id)`)
- genres use a `genres` table plus a `movie_genres` link table
- deleting a user or a movie deletes everything that belongs to it (`ON DELETE CASCADE`)
- movies keep the TMDB id so the seed script can run more than once

Items marked **DECIDE** are yours to settle before we write the real SQL.

## Relationships

```text
users  ──< ratings    >── movies >──< genres   (via movie_genres)
users  ──< reviews    >── movies
users  ──< watchlist  >── movies
users  ──< diary      >── movies
```

## Tables

### users
| Column | Type | Constraints |
|---|---|---|
| id | SERIAL | PRIMARY KEY |
| username | TEXT | NOT NULL, UNIQUE |
| email | TEXT | NOT NULL, UNIQUE |
| password_hash | TEXT | NOT NULL (an Argon2 hash, never the password) |
| created_at | TIMESTAMPTZ | NOT NULL, DEFAULT now() |

**Decided:** usernames are case-sensitive, so `Sam` and `sam` are different users. Emails are lowercased by the API before saving, so the same address can't register twice with different capitals.

### movies
| Column | Type | Constraints |
|---|---|---|
| id | SERIAL | PRIMARY KEY |
| tmdb_id | INTEGER | NOT NULL, UNIQUE (lets the seed script skip movies it already has) |
| title | TEXT | NOT NULL |
| overview | TEXT | |
| release_year | INTEGER | |
| runtime_minutes | INTEGER | CHECK (runtime_minutes > 0) |
| poster_path | TEXT | |
| backdrop_path | TEXT | |
| popularity | REAL | for "popular" sorting |
| vote_average | REAL | TMDB's score, for "top rated" sorting |

### genres
| Column | Type | Constraints |
|---|---|---|
| id | SERIAL | PRIMARY KEY |
| name | TEXT | NOT NULL, UNIQUE |

### movie_genres (link table)
| Column | Type | Constraints |
|---|---|---|
| movie_id | INTEGER | NOT NULL, REFERENCES movies(id) ON DELETE CASCADE |
| genre_id | INTEGER | NOT NULL, REFERENCES genres(id) ON DELETE CASCADE |
| | | PRIMARY KEY (movie_id, genre_id) |

### ratings
| Column | Type | Constraints |
|---|---|---|
| id | SERIAL | PRIMARY KEY |
| user_id | INTEGER | NOT NULL, REFERENCES users(id) ON DELETE CASCADE |
| movie_id | INTEGER | NOT NULL, REFERENCES movies(id) ON DELETE CASCADE |
| rating | INTEGER | NOT NULL, CHECK (rating BETWEEN 1 AND 10) |
| created_at | TIMESTAMPTZ | NOT NULL, DEFAULT now() |
| updated_at | TIMESTAMPTZ | NOT NULL, DEFAULT now() |
| | | UNIQUE (user_id, movie_id) |

### reviews
| Column | Type | Constraints |
|---|---|---|
| id | SERIAL | PRIMARY KEY |
| user_id | INTEGER | NOT NULL, REFERENCES users(id) ON DELETE CASCADE |
| movie_id | INTEGER | NOT NULL, REFERENCES movies(id) ON DELETE CASCADE |
| body | TEXT | NOT NULL |
| created_at | TIMESTAMPTZ | NOT NULL, DEFAULT now() |
| updated_at | TIMESTAMPTZ | NOT NULL, DEFAULT now() |
| | | UNIQUE (user_id, movie_id) |

The star rating lives in `ratings`, not here, so a review can exist without a rating and the other way round.

### watchlist
| Column | Type | Constraints |
|---|---|---|
| id | SERIAL | PRIMARY KEY |
| user_id | INTEGER | NOT NULL, REFERENCES users(id) ON DELETE CASCADE |
| movie_id | INTEGER | NOT NULL, REFERENCES movies(id) ON DELETE CASCADE |
| added_at | TIMESTAMPTZ | NOT NULL, DEFAULT now() |
| | | UNIQUE (user_id, movie_id) |

### diary
| Column | Type | Constraints |
|---|---|---|
| id | SERIAL | PRIMARY KEY |
| user_id | INTEGER | NOT NULL, REFERENCES users(id) ON DELETE CASCADE |
| movie_id | INTEGER | NOT NULL, REFERENCES movies(id) ON DELETE CASCADE |
| watched_on | DATE | NOT NULL |
| created_at | TIMESTAMPTZ | NOT NULL, DEFAULT now() |
| | | no UNIQUE: rewatches allowed |

**Decided: rewatches allowed.** A user can log the same movie on several dates, so:
- "films watched" counts **distinct** movies (`COUNT(DISTINCT movie_id)`)
- "watch time" counts every watch
- add an index on `(user_id, watched_on)` for the diary list and monthly stats

## Analytics check

| Stat | Source |
|---|---|
| Films watched | `diary` rows for the user |
| Watch time | `diary` → `movies.runtime_minutes` |
| Top genres | `diary` → `movie_genres` → `genres` |
| Per month / year | `diary.watched_on` |
| Rating distribution, average | `ratings.rating` |

## Decisions made
1. Usernames case-sensitive; emails lowercased by the API.
2. Diary allows rewatches.
3. A movie may be in the watchlist and the diary at the same time.
