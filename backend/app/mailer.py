"""Sending email. Off unless configured (EMAIL_BACKEND).

Uses the provider's HTTP API, not SMTP: Render's free plan blocks the SMTP
ports. Called from background tasks, after the response is sent, so a slow
mail provider never makes the visitor wait, and the response time can't
reveal whether an account exists.

A failure raises MailError, so whoever queued the email can try again.
"""

import logging

import httpx

from app.breaker import Breaker
from app.config import settings

log = logging.getLogger("reelmind.mail")
breaker = Breaker(name="The mail provider")


class MailError(Exception):
    """The email was not sent. `retryable` is False when sending the same
    message again would only be refused again."""

    def __init__(self, reason: str, *, retryable: bool = True) -> None:
        super().__init__(reason)
        self.retryable = retryable


def enabled() -> bool:
    return settings.email_backend != "off"


def send(to: str, subject: str, body: str) -> None:
    if settings.email_backend == "log":
        # Development only (config.py refuses it in production). print, not
        # log: the log filter would mask the link.
        print(f"\n--- email to {to} ---\n{subject}\n\n{body}\n---\n", flush=True)
        return
    if settings.email_backend == "brevo":
        _send_brevo(to, subject, body)


def _send_brevo(to: str, subject: str, body: str) -> None:
    if not breaker.allow():
        raise MailError("the mail provider keeps failing")
    try:
        httpx.post(
            "https://api.brevo.com/v3/smtp/email",
            headers={"api-key": settings.brevo_api_key or "", "accept": "application/json"},
            json={
                "sender": {"name": "ReelMind", "email": settings.email_from},
                "to": [{"email": to}],
                "subject": subject,
                "textContent": body,
            },
            timeout=10,
        ).raise_for_status()
    except Exception as error:
        status = error.response.status_code if isinstance(error, httpx.HTTPStatusError) else None
        # Other 4xx mean THIS message is refused: the provider itself is fine,
        # and one bad address must not stop everyone else's email.
        ours = status is not None and 400 <= status < 500 and status not in (401, 403, 408, 429)
        if ours:
            breaker.success()
        else:
            breaker.failure()
        reason = f"HTTP {status}" if status else type(error).__name__
        # Never log the address or link, and `from None`: the original error
        # must not travel along into someone else's traceback.
        log.error("email could not be sent: %s", reason)
        raise MailError(f"email could not be sent: {reason}", retryable=not ours) from None
    breaker.success()
