"""Sending email. Off unless configured (EMAIL_BACKEND).

Uses the provider's HTTP API, not SMTP: Render's free plan blocks the SMTP
ports. Called from background tasks, after the response is sent, so a slow
mail provider never makes the visitor wait, and the response time can't
reveal whether an account exists.
"""

import logging

import httpx

from app.config import settings

log = logging.getLogger("reelmind.mail")


def enabled() -> bool:
    return settings.email_backend != "off"


def send(to: str, subject: str, body: str) -> None:
    if settings.email_backend == "log":
        # Development only (config.py refuses it in production). print, not
        # log: the log filter would mask the link.
        print(f"\n--- email to {to} ---\n{subject}\n\n{body}\n---\n", flush=True)
        return
    if settings.email_backend == "brevo":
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
        except httpx.HTTPError as error:
            # The person can ask for another email; never log the address or link.
            log.error("email could not be sent: %s", type(error).__name__)
