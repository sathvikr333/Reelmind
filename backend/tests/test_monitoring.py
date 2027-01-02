"""Response times (p95), the requests-per-minute ceiling, and tracing."""

import json
import logging
import os
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import pytest

from app import metrics, throttle
from app.config import settings
from app.main import app

TOKEN = "m" * 40


# ---------- p95 ----------


def test_quantiles_from_buckets():
    counts = [0] * 12
    counts[3], counts[6] = 95, 5  # 95 between 50 and 100 ms, 5 between 0.5 and 1 s
    assert metrics.quantile(counts, 0.95) == pytest.approx(0.1)
    assert 0.5 < metrics.quantile(counts, 0.99) < 1
    assert metrics.quantile([0] * 12, 0.95) == 0
    assert metrics.quantile([0] * 11 + [3], 0.95) == 30  # beyond the last bucket


def test_a_report_every_quarter_of_an_hour_warns_about_slow_routes(monkeypatch, caplog):
    now = [0.0]
    monkeypatch.setattr(metrics, "clock", lambda: now[0])
    monkeypatch.setattr(logging.getLogger("reelmind"), "propagate", True)
    caplog.set_level(logging.INFO, "reelmind")
    metrics.reset()
    for _ in range(30):
        metrics.record("GET", "/slow", 200, 2.0)
        metrics.record("GET", "/fast", 200, 0.02)
    metrics.record("GET", "/rare", 200, 20.0)  # one request says nothing about a p95
    assert not caplog.records
    now[0] = metrics.REPORT_EVERY
    metrics.record("GET", "/fast", 200, 0.02)
    lines = {r.fields["route"]: (r.levelname, r.fields["p95_ms"]) for r in caplog.records}
    assert set(lines) == {"/slow", "/fast"}
    assert lines["/slow"][0] == "WARNING" and lines["/slow"][1] > 1000
    assert lines["/fast"][0] == "INFO" and lines["/fast"][1] <= 25


def test_metrics_need_the_token(client, monkeypatch):
    assert client.get("/metrics").status_code == 404  # not set up
    assert client.get("/metrics", headers={"Authorization": "Bearer None"}).status_code == 404
    monkeypatch.setattr(settings, "metrics_token", TOKEN)
    assert client.get("/metrics").status_code == 404
    assert client.get("/metrics", headers={"Authorization": f"Bearer {TOKEN}x"}).status_code == 404
    client.get("/genres")
    client.get("/movies/123456")
    client.request("BREW", "/movies/1")
    text = client.get("/metrics", headers={"Authorization": f"Bearer {TOKEN}"}).text
    assert 'reelmind_request_seconds_count{method="GET",route="/genres"} 1' in text
    assert 'route="/movies/{movie_id}",le="+Inf"} 1' in text  # the template, not the address
    assert 'method="OTHER"' in text and "123456" not in text and "/ping" not in text


def test_ping_shows_the_commit(client, monkeypatch):
    monkeypatch.setattr(settings, "render_git_commit", "0123456789abcdef")
    assert client.get("/ping").json() == {"status": "ok", "commit": "0123456"}


# ---------- requests per minute ----------


def test_a_visitor_over_the_ceiling_waits_and_others_do_not(client, monkeypatch):
    now = [600.0]
    monkeypatch.setattr(throttle, "clock", lambda: now[0])
    monkeypatch.setattr(settings, "requests_per_minute", 3)
    monkeypatch.setattr(settings, "trust_cloudflare_ip", True)
    ask = lambda ip="203.0.113.1", path="/genres": client.get(path, headers={"CF-Connecting-IP": ip})  # noqa: E731
    assert [ask().status_code for _ in range(4)] == [200, 200, 200, 429]
    refused = ask()
    assert refused.json()["code"] == "throttled" and refused.headers["retry-after"] == "60"
    assert refused.headers["x-request-id"]
    assert ask("203.0.113.2").status_code == 200
    assert [ask(path="/ping").status_code for _ in range(5)] == [200] * 5
    now[0] += 60
    assert ask().status_code == 200


def test_the_ceiling_answer_can_be_read_by_the_website(client, monkeypatch):
    monkeypatch.setattr(settings, "requests_per_minute", 1)
    client.get("/genres")
    refused = client.get("/genres", headers={"Origin": "http://localhost:5173"})
    assert refused.status_code == 429
    assert refused.headers["access-control-allow-origin"] == "http://localhost:5173"


def test_visitors_remembered_are_bounded(monkeypatch):
    monkeypatch.setattr(throttle, "MAX_VISITORS", 3)
    for n in range(10):
        throttle._over(f"198.51.100.{n}")
    assert len(throttle._seen) == 3


# ---------- tracing ----------


def test_tracing_is_not_even_loaded_when_off():
    code = "import sys, app.main; print(any(m.startswith('opentelemetry.sdk') for m in sys.modules))"
    assert _python(code) == "False"


def test_a_trace_reaches_the_service_without_private_data(engine):
    """The real SDK and exporter, sending to a small server of our own. In a
    separate process: OpenTelemetry's settings are global."""
    received = []

    class Collector(BaseHTTPRequestHandler):
        def do_POST(self):
            body = self.rfile.read(int(self.headers["Content-Length"]))
            received.append((self.path, self.headers.get("x-key"), self.headers.get("Content-Encoding"), body))
            self.send_response(200)
            self.end_headers()

        def log_message(self, *_):
            pass

    server = HTTPServer(("127.0.0.1", 0), Collector)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    code = """
from fastapi.testclient import TestClient
from app import jobs, tracing
from app.main import app
from app.database import engine
tracing.setup(engine)
c = TestClient(app)
print(c.get("/movies?q=secretsearch&limit=1").status_code, c.get("/ping").status_code)
tracing.shutdown()
"""
    try:
        out = _python(
            code,
            DATABASE_URL=engine.url.render_as_string(hide_password=False),
            OTEL_EXPORTER_OTLP_ENDPOINT=f"http://127.0.0.1:{server.server_port}",
            OTEL_EXPORTER_OTLP_HEADERS="X-Key=a%20c",
            OTEL_SAMPLE_RATIO="1",
            TMDB_READ_TOKEN="",
            LOG_FORMAT="json",
        )
    finally:
        server.shutdown()
    assert out.splitlines()[-1] == "200 200"
    path, key, encoding, body = received[0]
    assert (path, key, encoding) == ("/v1/traces", "a c", None)
    assert b"GET /movies" in body and b"SELECT" in body
    everything = b"".join(r[3] for r in received)
    assert b"secretsearch" not in everything and b"/ping" not in everything


def _python(code, **env) -> str:
    result = subprocess.run(  # noqa: S603
        [sys.executable, "-c", code],
        cwd=Path(__file__).parents[1],
        env={**os.environ, **env},
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert result.returncode == 0, result.stderr[-2000:]
    return result.stdout.strip()


def test_logs_are_still_json_with_a_route(client, capsys):
    from app.observability import _Formatter

    record = logging.LogRecord("reelmind.access", logging.INFO, "", 0, "request", (), None)
    record.fields = {"route": "/genres"}
    assert json.loads(_Formatter(True).format(record))["route"] == "/genres"
    assert app.router.lifespan_context is not None
