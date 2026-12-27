"""The diary: logging watches, rewatches, editing, public pages."""

from datetime import date, datetime, timedelta, timezone

from tests.test_movies import add_movie
from tests.test_watchlist import sign_up


def log(client, headers, movie_id, day):
    return client.post("/me/diary", json={"movie_id": movie_id, "watched_on": day}, headers=headers)


def test_log_and_rewatch(client, db):
    alice = sign_up(client, "alice")
    heat = add_movie(db, "Heat", runtime_minutes=170)
    first = log(client, alice, heat.id, "2026-01-10")
    assert first.status_code == 201
    assert first.json()["rewatch"] is False and first.json()["movie"]["title"] == "Heat"
    again = log(client, alice, heat.id, "2026-03-05").json()
    assert again["rewatch"] is True

    state = client.get(f"/movies/{heat.id}/me", headers=alice).json()
    assert state["times_watched"] == 2 and state["last_watched_on"] == "2026-03-05"


def test_logging_rules(client, db):
    alice = sign_up(client, "alice")
    heat = add_movie(db, "Heat")
    tomorrow_plus = (datetime.now(timezone.utc).date() + timedelta(days=3)).isoformat()
    assert log(client, alice, heat.id, tomorrow_plus).status_code == 422
    assert log(client, alice, heat.id, "1800-01-01").status_code == 422
    assert log(client, alice, heat.id, "not a date").status_code == 422
    assert log(client, alice, 999999, "2026-01-01").status_code == 404
    assert log(client, None, heat.id, "2026-01-01").status_code == 401


def test_diary_is_public_newest_first_in_pages(client, db):
    alice = sign_up(client, "alice")
    films = [add_movie(db, f"Film {i}") for i in range(5)]
    for i, film in enumerate(films):
        log(client, alice, film.id, (date(2026, 1, 1) + timedelta(days=i)).isoformat())
    log(client, alice, films[0].id, "2026-01-03")  # same day as Film 2: id breaks the tie

    seen, cursor = [], None
    while True:
        page = client.get("/users/ALICE/diary", params={"limit": 2} | ({"cursor": cursor} if cursor else {})).json()
        seen += [(e["watched_on"], e["movie"]["title"]) for e in page["items"]]
        cursor = page["next_cursor"]
        if not cursor:
            break
    assert len(seen) == 6 and seen[0] == ("2026-01-05", "Film 4")
    assert [d for d, _ in seen] == sorted([d for d, _ in seen], reverse=True)
    assert client.get("/users/nobody_here/diary").status_code == 404


def test_only_the_owner_can_change_or_delete_an_entry(client, db):
    alice, bob = sign_up(client, "alice"), sign_up(client, "bob")
    heat = add_movie(db, "Heat")
    entry_id = log(client, alice, heat.id, "2026-01-10").json()["id"]

    # Someone else's entry looks like it doesn't exist (404, not 403).
    assert client.patch(f"/me/diary/{entry_id}", json={"watched_on": "2026-01-11"}, headers=bob).status_code == 404
    assert client.delete(f"/me/diary/{entry_id}", headers=bob).status_code == 404

    moved = client.patch(f"/me/diary/{entry_id}", json={"watched_on": "2026-02-01"}, headers=alice)
    assert moved.status_code == 200 and moved.json()["watched_on"] == "2026-02-01"
    assert client.delete(f"/me/diary/{entry_id}", headers=alice).status_code == 204
    assert client.get("/users/alice/diary").json()["items"] == []
