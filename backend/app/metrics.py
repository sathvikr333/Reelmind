"""How fast is each route, and how often does it fail?

An average hides the slow requests people complain about. The p95 is the time
that 95 of 100 requests stay under, so it shows them.

Times are counted in buckets ("up to 100 ms", "up to 250 ms"...) instead of
kept one by one: the memory stays the same however many requests come, and
the buckets of several copies of the API can simply be added up. The price is
that a p95 is an estimate inside its bucket.

Two ways to see them:
- a log line per route every 15 minutes, a WARNING when it is slow
- GET /metrics (needs METRICS_TOKEN), in the format Prometheus and Grafana read
"""

import logging
import threading
import time
from bisect import bisect_left

from app.config import settings

log = logging.getLogger("reelmind.latency")

BUCKETS = (0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0, 10.0, 30.0)  # seconds
METHODS = {"GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"}
REPORT_EVERY = 15 * 60
MIN_REQUESTS = 20  # with fewer, one slow request IS the p95

Route = tuple[str, str]  # ("GET", "/movies/{movie_id}")

clock = time.monotonic  # tests replace it
_lock = threading.Lock()
_total: dict[Route, list] = {}  # since the start: [counts per bucket, seconds]
_window: dict[Route, list[int]] = {}  # since the last report
_errors: dict[Route, int] = {}
_reported_at = clock()


def reset() -> None:
    global _reported_at
    with _lock:
        _total.clear()
        _window.clear()
        _errors.clear()
        _reported_at = clock()


def quantile(counts: list[int], q: float) -> float:
    """The time (seconds) that a share `q` of the requests stayed under."""
    rank = q * sum(counts)
    seen = 0
    for i, count in enumerate(counts):
        if count and seen + count >= rank:
            if i == len(BUCKETS):  # slower than the last bucket: at least this
                return BUCKETS[-1]
            low = BUCKETS[i - 1] if i else 0.0
            return low + (BUCKETS[i] - low) * (rank - seen) / count
        seen += count
    return 0.0


def record(method: str, route: str, status: int, seconds: float) -> None:
    """Called once per request. `route` is the template, so there are only as
    many entries as routes; an invented method counts as OTHER."""
    global _reported_at
    key = (method if method in METHODS else "OTHER", route)
    bucket = bisect_left(BUCKETS, seconds)
    due = None
    with _lock:
        counts = _total.setdefault(key, [[0] * (len(BUCKETS) + 1), 0.0])
        counts[0][bucket] += 1
        counts[1] += seconds
        _window.setdefault(key, [0] * (len(BUCKETS) + 1))[bucket] += 1
        if status >= 500:
            _errors[key] = _errors.get(key, 0) + 1
        if clock() - _reported_at >= REPORT_EVERY:
            due = dict(_window)
            _window.clear()
            _reported_at = clock()
    if due:
        _report(due)


def _report(window: dict[Route, list[int]]) -> None:
    for (method, route), counts in sorted(window.items()):
        n = sum(counts)
        if n < MIN_REQUESTS:
            continue
        p50, p95 = (round(quantile(counts, q) * 1000) for q in (0.5, 0.95))
        slow = p95 > settings.slow_p95_ms
        log.log(
            logging.WARNING if slow else logging.INFO,
            "slow route" if slow else "latency",
            extra={"fields": {"method": method, "route": route, "requests": n, "p50_ms": p50, "p95_ms": p95}},
        )


def _label(text: str) -> str:
    return text.replace("\\", "\\\\").replace('"', '\\"')


def as_text() -> str:
    """Everything since the start, in Prometheus's text format."""
    with _lock:
        total = {key: (list(counts), seconds) for key, (counts, seconds) in _total.items()}
        errors = dict(_errors)
    name = "reelmind_request_seconds"
    lines = [f"# HELP {name} Time to answer a request.", f"# TYPE {name} histogram"]
    for (method, route), (counts, seconds) in sorted(total.items()):
        labels = f'method="{_label(method)}",route="{_label(route)}"'
        running = 0
        for limit, count in zip((*BUCKETS, "+Inf"), counts, strict=True):
            running += count  # each bucket also holds the faster ones
            lines.append(f'{name}_bucket{{{labels},le="{limit}"}} {running}')
        lines += [f"{name}_sum{{{labels}}} {seconds:.6f}", f"{name}_count{{{labels}}} {running}"]
    name = "reelmind_server_errors_total"
    lines += [f"# HELP {name} Answers with a 5xx status.", f"# TYPE {name} counter"]
    for (method, route), count in sorted(errors.items()):
        lines.append(f'{name}{{method="{_label(method)}",route="{_label(route)}"}} {count}')
    return "\n".join(lines) + "\n"
