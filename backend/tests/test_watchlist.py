"""The signed-in user's watchlist: /me/watchlist."""

from tests.test_movies import add_movie


def sign_up(client, name):
    body = client.post(
        "/auth/register", json={"username": name, "email": f"{name}@example.com", "password": "long enough pw"}
    ).json()
    return {"Authorization": f"Bearer {body['access_token']}"}


def test_watchlist_needs_sign_in(client, db):
    movie = add_movie(db, "Heat")
    assert client.get("/me/watchlist").status_code == 401
    assert client.put(f"/me/watchlist/{movie.id}").status_code == 401


def test_add_list_and_remove(client, db):
    alice = sign_up(client, "alice")
    heat, up = add_movie(db, "Heat"), add_movie(db, "Up")

    assert client.put(f"/me/watchlist/{heat.id}", headers=alice).status_code == 204
    assert client.put(f"/me/watchlist/{up.id}", headers=alice).status_code == 204
    assert [m["title"] for m in client.get("/me/watchlist", headers=alice).json()] == ["Up", "Heat"]  # newest first

    assert client.delete(f"/me/watchlist/{heat.id}", headers=alice).status_code == 204
    assert [m["title"] for m in client.get("/me/watchlist", headers=alice).json()] == ["Up"]


def test_adding_or_removing_twice_is_harmless(client, db):
    alice = sign_up(client, "alice")
    heat = add_movie(db, "Heat")
    for _ in range(2):
        assert client.put(f"/me/watchlist/{heat.id}", headers=alice).status_code == 204
    assert len(client.get("/me/watchlist", headers=alice).json()) == 1
    for _ in range(2):
        assert client.delete(f"/me/watchlist/{heat.id}", headers=alice).status_code == 204


def test_adding_a_missing_film_is_404(client):
    assert client.put("/me/watchlist/999999", headers=sign_up(client, "alice")).status_code == 404


def test_users_only_see_their_own_watchlist(client, db):
    alice, bob = sign_up(client, "alice"), sign_up(client, "bob")
    heat = add_movie(db, "Heat")
    client.put(f"/me/watchlist/{heat.id}", headers=alice)

    assert client.get("/me/watchlist", headers=bob).json() == []
    client.delete(f"/me/watchlist/{heat.id}", headers=bob)  # bob can't remove alice's
    assert len(client.get("/me/watchlist", headers=alice).json()) == 1
