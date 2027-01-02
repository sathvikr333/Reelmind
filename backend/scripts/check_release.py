"""After a deploy: does the new version work? If not, go back to the last one.

    python scripts/check_release.py --api https://... [--site https://...] --commit <sha> [--rollback]

Run by .github/workflows/release.yml. Uses only Python's standard library, so
it needs no install.

1. Wait until GET /ping answers with the new commit, or one with the same
   backend/ folder: Render doesn't deploy a push that only changes the website
   or the docs. If it never does, Render refused the release itself (build
   failed, or it didn't start) and the old one is still serving: report it,
   nothing to roll back.
   Render deploys once every check on the commit has passed, and may count this
   very check among them: each would wait for the other. So after a few minutes
   without a deploy we ask Render for it.
2. Ask the new version for a few things real visitors need. Each may fail
   twice, because a free server needs a moment after starting.
3. With --rollback, if it doesn't work: tell Render to go back to the deploy
   before this one (needs RENDER_API_KEY and RENDER_SERVICE_ID), and check
   that one. The database is not rolled back: see scripts/migrate.py.
"""

import argparse
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request

RENDER = "https://api.render.com/v1"
DEPLOY_WAIT = 20 * 60
ASK_AFTER = 3 * 60
TRIES = 3


def fetch(url: str, *, method: str = "GET", token: str | None = None, body: dict | None = None):
    """(status, parsed JSON or text). A network problem counts as status 0."""
    headers = {"Accept": "application/json, text/html", "User-Agent": "release-check"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    data = json.dumps(body).encode() if body is not None else None
    if data:
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(url, data=data, headers=headers, method=method)  # noqa: S310 (our own https URLs)
    try:
        with urllib.request.urlopen(request, timeout=60) as response:  # noqa: S310
            status, text = response.status, response.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as error:
        return error.code, None
    except OSError:  # URLError, a timeout, a reset
        return 0, None
    try:
        return status, json.loads(text)
    except ValueError:
        return status, text


def live_commit(api: str) -> str | None:
    status, answer = fetch(f"{api}/ping")
    return answer.get("commit") if status == 200 and isinstance(answer, dict) else None


def same_backend(one: str, other: str) -> bool:
    """False too when git doesn't know a commit: then we keep waiting."""
    command = ["git", "diff", "--quiet", one, other, "--", ":/backend"]
    return subprocess.run(command, capture_output=True, check=False).returncode == 0  # noqa: S603


class Superseded(Exception):
    """A newer commit went live instead: its own check is next in the queue."""


class Render:
    """The few things we ask of Render's API."""

    def __init__(self, key: str, service: str) -> None:
        self._key, self._deploys_url = key, f"{RENDER}/services/{service}/deploys"
        self._rollback_url = f"{RENDER}/services/{service}/rollback"
        self._asked = False

    def deploys(self) -> list[dict]:
        """Newest first; empty when Render can't be asked."""
        status, entries = fetch(f"{self._deploys_url}?limit=20", token=self._key)
        return [e.get("deploy", e) for e in entries] if status == 200 and isinstance(entries, list) else []

    def go_back_to(self, deploy: dict) -> bool:
        return self._post(self._rollback_url, {"deployId": deploy["id"]})

    def while_waiting(self, commit: str, waited: float) -> None:
        for deploy in self.deploys():
            if sha(deploy).startswith(commit[:7]):
                return  # on its way
            if deploy.get("status") == "live" and self._newer(deploy, commit):
                raise Superseded
        if waited >= ASK_AFTER and not self._asked:
            self._asked = True
            print("Render hasn't started this deploy: asking for it.")
            self._post(self._deploys_url, {"commitId": commit})

    def _newer(self, deploy: dict, commit: str) -> bool:
        command = ["git", "merge-base", "--is-ancestor", sha(deploy), commit]
        # 1 = not an ancestor of ours (128 = git doesn't know it: pushed after
        # we were checked out).
        return subprocess.run(command, capture_output=True, check=False).returncode != 0  # noqa: S603

    def _post(self, url: str, body: dict) -> bool:
        status, _ = fetch(url, method="POST", token=self._key, body=body)
        if status not in (200, 201, 202):
            print(f"Render refused (HTTP {status}).")
        return status in (200, 201, 202)


def sha(deploy: dict) -> str:
    return (deploy.get("commit") or {}).get("id") or ""


def wait_for(
    api: str, commit: str, seconds: float = DEPLOY_WAIT, pause: float = 15, render: Render | None = None
) -> str | None:
    """The commit that is live once it has `commit`'s backend, or None."""
    started = time.monotonic()
    until = started + seconds
    while True:
        live = live_commit(api)
        if live and (live == commit[:7] or same_backend(live, commit)):
            return live
        if render:
            render.while_waiting(commit, time.monotonic() - started)
        if time.monotonic() >= until:
            return None
        time.sleep(pause)


def checks(api: str, site: str | None) -> dict:
    """name -> (address, what a good answer looks like)"""
    all_checks = {
        "database": (f"{api}/health", lambda a: a.get("database") == "connected"),
        "film list": (f"{api}/movies?limit=5", lambda a: isinstance(a.get("items"), list) and a["total"] >= 0),
        "search": (f"{api}/movies?limit=5&genre=Drama", lambda a: isinstance(a.get("items"), list)),
        "genres": (f"{api}/genres", lambda a: isinstance(a, list) and len(a) > 0),
    }
    if site:
        all_checks["website"] = (f"{site}/", lambda a: '<div id="root"' in a)
        all_checks["website to API"] = (f"{site}/api/ping", lambda a: a.get("status") == "ok")
    return all_checks


def failures(api: str, site: str | None, pause: float = 10) -> list[str]:
    bad = []
    for name, (url, good) in checks(api, site).items():
        for attempt in range(1, TRIES + 1):
            status, answer = fetch(url)
            try:
                ok = status == 200 and good(answer)
            except (AttributeError, KeyError, TypeError):
                ok = False
            if ok:
                break
            if attempt < TRIES:
                time.sleep(pause)
        print(f"{'ok    ' if ok else 'FAILED'} {name} (HTTP {status})")
        if not ok:
            bad.append(name)
    return bad


def earlier_deploys(deploys: list[dict], commit: str) -> list[dict]:
    """Deploys that worked once, with other code than `commit`, newest first.
    Render calls a replaced deploy "deactivated"."""
    found, seen = [], {commit[:7]}
    for deploy in deploys:
        code = sha(deploy)[:7]
        if deploy.get("status") == "deactivated" and code and code not in seen:
            seen.add(code)
            found.append(deploy)
    return found


def roll_back(api: str, commit: str, render: Render) -> bool:
    # Two tries: the one before may be broken too, if this release followed it
    # so quickly that nobody noticed.
    for target in earlier_deploys(render.deploys(), commit)[:2]:
        if not render.go_back_to(target):
            return False
        print(f"Going back to {sha(target)[:7]}...")
        if wait_for(api, sha(target)) and not failures(api, None):
            return True
        print("That version doesn't work either.")
    print("No earlier version works. Look at Render's dashboard now.")
    return False


def main() -> int:
    parser = argparse.ArgumentParser(description="Check a release, and go back if it is broken.")
    parser.add_argument("--api", required=True)
    parser.add_argument("--site")
    parser.add_argument("--commit", required=True)
    parser.add_argument("--rollback", action="store_true")
    args = parser.parse_args()
    api, site = args.api.rstrip("/"), args.site.rstrip("/") if args.site else None

    render = None
    if args.rollback:
        key, service = os.environ.get("RENDER_API_KEY"), os.environ.get("RENDER_SERVICE_ID")
        if not key or not service:
            # Green on purpose: a red check would stop Render's own deploy.
            print("Not checked: RENDER_API_KEY and RENDER_SERVICE_ID aren't set.")
            return 0
        render = Render(key, service)

    try:
        live = wait_for(api, args.commit, render=render)
    except Superseded:
        print("A newer version is live already: its own check comes next.")
        return 0
    if not live:
        print(f"{args.commit[:7]} never went live: see its log in Render. The earlier version is still serving.")
        return 1
    print(f"{live} is live.")
    bad = failures(api, site)
    if not bad:
        print("The release works.")
        return 0
    # The website is on Vercel: going back on Render wouldn't repair it.
    if render and any(not name.startswith("website") for name in bad):
        print("Rolled back; the earlier version works." if roll_back(api, live, render) else "NOT rolled back.")
    return 1  # red either way: somebody has to look


if __name__ == "__main__":
    sys.exit(main())
