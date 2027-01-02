"""Traces: where did the time of one request go?

A trace is a tree of "spans", each a named piece of work with a start and an
end: the request, its SQL queries, a call to TMDB. They go to any service that
understands OpenTelemetry (Grafana, Honeycomb, Jaeger...).

Off unless OTEL_EXPORTER_OTLP_ENDPOINT is set, and then the SDK isn't even
imported: span() costs next to nothing. One request in ten is recorded
(OTEL_SAMPLE_RATIO), and spans are sent by a background thread.

Our own spans, not ready-made ones: those for web frameworks record full
addresses, so what people search for, and visitors' IPs. Here a span has the
route's TEMPLATE and the SQL text without its values.
"""

import logging
from contextlib import nullcontext
from urllib.parse import unquote

from sqlalchemy import event

from app.config import settings

log = logging.getLogger("reelmind.tracing")
_tracer = None
_provider = None


def setup(engine) -> None:
    """Once, at start."""
    global _tracer, _provider
    if not settings.otel_exporter_otlp_endpoint or _tracer is not None:
        return
    from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
    from opentelemetry.sdk.resources import Resource
    from opentelemetry.sdk.trace import TracerProvider
    from opentelemetry.sdk.trace.export import BatchSpanProcessor
    from opentelemetry.sdk.trace.sampling import ParentBased, TraceIdRatioBased

    pairs = (pair.split("=", 1) for pair in (settings.otel_exporter_otlp_headers or "").split(",") if "=" in pair)
    provider = TracerProvider(
        resource=Resource.create(
            {"service.name": "reelmind-api", "service.version": (settings.render_git_commit or "dev")[:7]}
        ),
        sampler=ParentBased(TraceIdRatioBased(settings.otel_sample_ratio)),
    )
    exporter = OTLPSpanExporter(
        endpoint=settings.otel_exporter_otlp_endpoint.rstrip("/") + "/v1/traces",
        headers={name.strip().lower(): unquote(value.strip()) for name, value in pairs},  # "Basic%20..."
        timeout=5,
    )
    # A small queue: if the service is down, spans are dropped, not collected.
    provider.add_span_processor(BatchSpanProcessor(exporter, max_queue_size=512, max_export_batch_size=128))
    _tracer, _provider = provider.get_tracer("reelmind"), provider
    _trace_queries(engine)
    log.info("tracing is on: %s of requests", settings.otel_sample_ratio)


def _trace_queries(engine) -> None:
    """A span per SQL statement. SQLAlchemy calls these around each one."""

    @event.listens_for(engine, "before_cursor_execute")
    def started(_conn, _cursor, statement, _parameters, context, _many):
        # The text only: the values are passed separately and stay out.
        if _tracer is not None:
            attributes = {"db.system.name": "postgresql", "db.query.text": statement[:2000]}
            context.span = _tracer.start_span(statement.split(None, 1)[0].upper(), attributes=attributes)

    @event.listens_for(engine, "after_cursor_execute")
    def finished(_conn, _cursor, _statement, _parameters, context, _many):
        _end(context)

    @event.listens_for(engine, "handle_error")
    def failed(error):
        _end(error.execution_context, type(error.original_exception).__name__)


def _end(context, error: str | None = None) -> None:
    query = getattr(context, "span", None)  # context is None when connecting failed
    if query is not None:
        if error:
            query.set_attribute("error.type", error)
        query.end()
        context.span = None


def shutdown() -> None:
    """Send what is still waiting."""
    global _tracer, _provider
    if _provider is None:
        return
    _provider.shutdown()
    _tracer = _provider = None


def trace_id() -> str | None:
    """The id of the trace we are in, if it is being recorded: for the logs."""
    if _tracer is None:
        return None
    from opentelemetry import trace

    context = trace.get_current_span().get_span_context()
    return f"{context.trace_id:032x}" if context.is_valid and context.trace_flags.sampled else None


def span(name: str, **attributes):
    """`with span("tmdb search"):` a named piece of work inside the current one."""
    if _tracer is None:
        return nullcontext()
    # Not the exception: its message could quote what somebody typed.
    return _tracer.start_as_current_span(
        name, attributes=attributes, record_exception=False, set_status_on_exception=False
    )
