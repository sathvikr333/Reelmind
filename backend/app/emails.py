"""The emails with a link in them, sent by the job queue (app/jobs.py).

The link is made when the email is sent, not when it is asked for. So the job
only holds a user id: a token waiting in the jobs table could be used by
anyone who can read that table.
"""

from datetime import timedelta

from sqlalchemy import delete
from sqlalchemy.orm import Session

from app import jobs, mailer, sessions
from app.config import settings
from app.models import EmailToken, Job, User
from app.security import new_token

VERIFY_FOR = timedelta(hours=24)
RESET_FOR = timedelta(minutes=30)


def make_link(db: Session, user_id: int, purpose: str, lasts: timedelta, page: str) -> str:
    """A new single-use link; earlier ones of the same kind stop working.
    The token follows a '#': browsers never send that part to any server, so
    it can't end up in access logs or a Referer header."""
    raw, token_hash = new_token()
    db.execute(delete(EmailToken).where(EmailToken.user_id == user_id, EmailToken.purpose == purpose))
    db.add(EmailToken(token_hash=token_hash, user_id=user_id, purpose=purpose, expires_at=sessions.now() + lasts))
    return f"{settings.public_url.rstrip('/')}/{page}#token={raw}"


@jobs.handler("verify_email")
def send_verification(db: Session, payload: dict) -> None:
    user = db.get(User, payload["user_id"])
    if user is None or user.email_verified_at:
        return  # deleted the account, or confirmed it meanwhile
    link = make_link(db, user.id, "verify", VERIFY_FOR, "verify-email")
    to = user.email
    db.commit()  # the link must work when it arrives; also frees the connection
    mailer.send(
        to,
        "Confirm your email for ReelMind",
        f"Open this link to confirm your email address:\n\n{link}\n\n"
        "It works once, for 24 hours. If you didn't sign up for ReelMind, ignore this email.",
    )


@jobs.handler("reset_password")
def send_reset(db: Session, payload: dict) -> None:
    user = db.get(User, payload["user_id"])
    if user is None:
        return
    link = make_link(db, user.id, "reset", RESET_FOR, "reset-password")
    to = user.email
    db.commit()
    mailer.send(
        to,
        "Reset your ReelMind password",
        f"Open this link to choose a new password:\n\n{link}\n\n"
        "It works once, for 30 minutes. If you didn't ask for this, ignore this email: nothing has changed.",
    )


# ---------- "was this you?" ----------

NOTICES = {
    "two_factor_on": (
        "Two-factor sign-in is on",
        "Two-factor sign-in was switched on for your ReelMind account, and your other devices were signed out.",
    ),
    "two_factor_off": (
        "Two-factor sign-in is off",
        "Two-factor sign-in was switched off for your ReelMind account. Your password alone now signs in.",
    ),
    "guessing": (
        "Someone may know your password",
        "Someone entered your correct ReelMind password today, and then several wrong codes. They did not get in.",
    ),
}


def tell_owner(db: Session, user: User, notice: str, queue: jobs.Queue | None = None) -> None:
    """The caller commits. Only to an address that is proven theirs: otherwise
    signing up with someone else's would be a way to send them email."""
    if not mailer.enabled() or user.email_verified_at is None:
        return
    if queue:
        queue.add("security_notice", user_id=user.id, notice=notice)
    else:  # where the answer is an error; the caller calls jobs.kick()
        db.add(Job(kind="security_notice", payload={"user_id": user.id, "notice": notice}))


@jobs.handler("security_notice")
def send_notice(db: Session, payload: dict) -> None:
    user = db.get(User, payload["user_id"])
    if user is None:
        return
    subject, text = NOTICES[payload["notice"]]
    to = user.email
    db.commit()
    mailer.send(
        to,
        subject,
        f"{text}\n\nIf this wasn't you, choose a new password now:\n{settings.public_url.rstrip('/')}/settings",
    )
