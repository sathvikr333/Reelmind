"""Profile pictures: what gets accepted, what gets stored, and serving it."""

import struct
import zlib
from io import BytesIO

import pytest
from PIL import Image

from app import ratelimit
from app.main import app
from app.storage import AVATAR_NAME, LocalStorage, get_storage, new_avatar_name
from tests.helpers_tdd import auth, cheap_hashing, make_user  # noqa: F401


class MemoryStorage:
    def __init__(self):
        self.files: dict[str, bytes] = {}
        self.fail = False
        self.asked: list[str] = []

    def put(self, name, data, content_type):
        if self.fail:
            raise OSError("storage is down")
        assert content_type == "image/webp"
        self.files[name] = data

    def get(self, name):
        self.asked.append(name)
        return self.files.get(name)

    def delete(self, name):
        if self.fail:
            raise OSError("storage is down")
        self.files.pop(name, None)


@pytest.fixture
def store(client, monkeypatch):
    storage = MemoryStorage()
    monkeypatch.setattr("app.storage._configured", lambda: storage)  # what the job queue uses
    app.dependency_overrides[get_storage] = lambda: storage
    return storage


@pytest.fixture
def alice(db):
    return make_user(db, "alice")


def picture(fmt="JPEG", size=(400, 300), color=(200, 30, 30), **save) -> bytes:
    out = BytesIO()
    Image.new("RGB", size, color).save(out, fmt, **save)
    return out.getvalue()


def upload(client, user, data, content_type="image/jpeg"):
    headers = {**(auth(user) if user else {}), "Content-Type": content_type}
    return client.put("/me/avatar", content=data, headers=headers)


def stored(store) -> Image.Image:
    [data] = store.files.values()
    return Image.open(BytesIO(data))


@pytest.mark.parametrize("fmt", ["JPEG", "PNG", "WEBP"])
def test_accepted_formats_become_a_320_webp(client, db, store, alice, fmt):
    response = upload(client, alice, picture(fmt), "application/octet-stream")
    assert response.status_code == 200, response.text
    out = stored(store)
    assert (out.format, out.size) == ("WEBP", (320, 320))
    [name] = store.files
    assert AVATAR_NAME.fullmatch(name) and response.json()["avatar_url"] == f"/media/avatars/{name}"
    assert client.get("/users/alice").json()["avatar_url"] == f"/media/avatars/{name}"


def test_no_exif_or_gps_survives_and_the_upload_is_not_stored(client, db, store, alice):
    exif = Image.Exif()
    exif[0x010F] = "SecretCameraMaker"
    exif[0x8825] = {1: "N", 2: (51.0, 30.0, 0.0)}
    data = picture(exif=exif.tobytes(), comment=b"SECRET COMMENT") + b"<script>appended</script>"
    assert b"SecretCameraMaker" in data
    assert upload(client, alice, data).status_code == 200
    [saved] = store.files.values()
    out = stored(store)
    assert not dict(out.getexif()) and "exif" not in out.info and "xmp" not in out.info
    for secret in (b"SecretCameraMaker", b"SECRET COMMENT", b"<script>", b"EXIF"):
        assert secret not in saved


def test_exif_orientation_is_applied_before_it_is_dropped(client, db, store, alice):
    image = Image.new("RGB", (400, 400), (0, 0, 255))
    image.paste((255, 0, 0), (0, 0, 200, 400))  # left half red
    exif = Image.Exif()
    exif[0x0112] = 6  # show rotated 90 degrees clockwise: red goes to the top
    out = BytesIO()
    image.save(out, "JPEG", exif=exif.tobytes(), quality=95)
    assert upload(client, alice, out.getvalue()).status_code == 200
    result = stored(store).convert("RGB")
    top, bottom = result.getpixel((160, 20)), result.getpixel((160, 300))
    assert top[0] > 200 and top[2] < 60
    assert bottom[2] > 200 and bottom[0] < 60


def png_header(width, height) -> bytes:
    """A few dozen bytes claiming to be a huge picture."""

    def chunk(kind, body):
        return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))

    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(b"\0")) + chunk(b"IEND", b"")


BAD = {
    "empty": b"",
    "text": b"just some text pretending to be a jpg",
    "svg": b'<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>',
    "html": b"<!doctype html><script>alert(1)</script>",
    "gif": picture("GIF"),
    "bmp": picture("BMP"),
    "truncated jpeg": picture("JPEG", (1000, 1000))[:700],
    "truncated png": picture("PNG")[:100],
    "truncated webp": picture("WEBP")[:50],
    "magic only": b"\xff\xd8\xff\xe0",
    "too small": picture("PNG", (63, 200)),
    "too wide": png_header(8001, 100),
    "too many pixels": png_header(6000, 4001),
    "decompression bomb": png_header(100_000, 100_000),
}


@pytest.mark.parametrize("name", BAD)
def test_bad_files_are_refused_and_nothing_is_stored(client, db, store, alice, name):
    response = upload(client, alice, BAD[name])
    assert (response.status_code, response.json()["code"]) == (422, "bad_image"), response.text
    assert store.files == {}
    db.expire_all()
    assert alice.avatar_key is None


def test_over_5_mb_is_413(client, db, store, alice):
    data = picture() + b"\0" * (5 * 1024 * 1024)
    assert upload(client, alice, data).status_code == 413
    assert upload(client, alice, iter([data[:100], data[100:]])).status_code == 413  # chunked: no length header
    assert store.files == {}


def test_the_minimum_size_is_accepted(client, db, store, alice):
    assert upload(client, alice, picture("PNG", (64, 64))).status_code == 200


def test_upload_and_removal_need_sign_in(client, db, store):
    assert upload(client, None, picture()).status_code == 401
    assert client.delete("/me/avatar").status_code == 401
    assert store.files == {}


def test_replacing_and_removing_delete_the_old_file(client, db, store, alice):
    upload(client, alice, picture())
    [first] = store.files
    upload(client, alice, picture(color=(0, 200, 0)))
    [second] = store.files
    assert first != second
    response = client.delete("/me/avatar", headers=auth(alice))
    assert response.json()["avatar_url"] is None and store.files == {}
    assert client.delete("/me/avatar", headers=auth(alice)).status_code == 200


def test_a_storage_failure_keeps_the_old_picture(client, db, store, alice):
    upload(client, alice, picture())
    [first] = store.files
    store.fail = True
    response = upload(client, alice, picture(color=(0, 200, 0)))
    assert (response.status_code, response.json()["code"]) == (503, "storage_down")
    db.expire_all()
    assert alice.avatar_key == first and list(store.files) == [first]
    assert client.delete("/me/avatar", headers=auth(alice)).status_code == 200  # a left-over file is harmless


def test_uploads_switched_off(client, db, alice):
    app.dependency_overrides[get_storage] = lambda: None
    assert upload(client, alice, picture()).json()["code"] == "uploads_off"
    assert client.get("/features").json()["avatars"] is False
    assert client.get(f"/media/avatars/{new_avatar_name()}").status_code == 404


def test_uploads_are_rate_limited(client, db, store, alice):
    codes = [upload(client, alice, b"junk").status_code for _ in range(21)]
    assert codes == [422] * 20 + [429]


def test_serving_a_picture_has_safe_headers(client, db, store, alice):
    url = upload(client, alice, picture()).json()["avatar_url"]
    response = client.get(url)  # no token needed
    assert response.status_code == 200 and response.content == next(iter(store.files.values()))
    assert response.headers["content-type"] == "image/webp"
    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.headers["content-security-policy"] == "default-src 'none'"
    assert "max-age=86400" in response.headers["cache-control"]


@pytest.mark.parametrize(
    "path",
    [
        "..%2F.env",
        "..%2F..%2F.env",
        "%2E%2E%5C.env",
        "..",
        ".env",
        "a" * 32 + ".png",
        "a" * 31 + ".webp",
        "a" * 32 + ".webp%00.env",
        "%2e%2e%2f" + "a" * 29 + ".webp",
        "C%3A%5Cwindows%5Cwin.ini",
    ],
)
def test_path_traversal_names_are_404_and_never_reach_storage(client, store, path):
    assert client.get(f"/media/avatars/{path}").status_code == 404
    assert store.asked == []


def test_local_storage_round_trip(tmp_path):
    storage = LocalStorage(str(tmp_path / "media"))
    name = new_avatar_name()
    assert storage.get(name) is None
    storage.put(name, b"abc", "image/webp")
    assert storage.get(name) == b"abc" and (tmp_path / "media" / name).is_file()
    storage.delete(name)
    storage.delete(name)
    assert storage.get(name) is None
    assert len({new_avatar_name() for _ in range(100)}) == 100


@pytest.mark.parametrize("error", [TypeError("bad tag"), struct.error("short"), KeyError(1)])
def test_whatever_pillow_trips_over_is_a_bad_picture_not_a_crash(client, db, store, alice, monkeypatch, error):
    def damaged(_image, **_options):
        raise error

    monkeypatch.setattr("app.images.ImageOps.exif_transpose", damaged)
    response = upload(client, alice, picture())
    assert (response.status_code, response.json()["code"]) == (422, "bad_image")
    assert store.files == {}


def test_over_the_limit_the_body_is_not_even_read(client, db, store, alice, monkeypatch):
    monkeypatch.setattr("app.routers.settings.UPLOADS", ratelimit.Limit("avatar:user", 0, 3600))
    read = []

    async def reading(_request):
        read.append(1)
        return b""

    monkeypatch.setattr("starlette.requests.Request.body", reading)
    assert upload(client, alice, picture()).status_code == 429
    assert read == []


def test_only_a_few_pictures_at_once_and_the_place_is_given_back(client, db, store, alice, monkeypatch):
    for others in ({-1, -2, -3, -4}, {alice.id}):  # full, or a second one of your own
        monkeypatch.setattr("app.routers.settings._uploading", others)
        busy = upload(client, alice, picture())
        assert (busy.status_code, busy.json()["code"], busy.headers["Retry-After"]) == (503, "busy", "5")
    monkeypatch.setattr("app.routers.settings._uploading", set())
    for data in (b"junk", b"junk", b"junk", b"junk", b"junk"):  # a refused one frees its place too
        assert upload(client, alice, data).status_code == 422
    assert upload(client, alice, picture()).status_code == 200
