"""Looking after your account: password, devices, email, deletion.

Changing the password or deleting the account asks for the password again.
Paths are under /auth so that the refresh cookie, which the browser only
sends there, can tell which of your devices is asking.
"""

import re
import uuid
from datetime import timedelta

from fastapi import APIRouter, BackgroundTasks, Cookie, Depends, HTTPException, Request, Response, status
from sqlalchemy import delete, func, select, update
from sqlalchemy.orm import Session

from app import group_rules, mailer, ratelimit, sessions
from app.config import settings
from app.database import get_db
from app.deps import get_current_user
from app.errors import ApiError
from app.models import EmailToken, RefreshToken, User
from app.observability import security_event
from app.schemas import AuthOut, EmailLink, PasswordChange, PasswordConfirm, ResetConfirm, ResetRequest, SessionOut
from app.security import hash_password, hash_token, new_token, verify_password
from app.storage import Storage, delete_quietly, get_storage

router = APIRouter(prefix="/auth", tags=["account"])

REAUTH = ratelimit.Limit("reauth:user", 10, 15 * 60)
EMAILS_PER_USER = ratelimit.Limit("email:user", 5, 60 * 60)
EMAILS_PER_IP = ratelimit.Limit("email:ip", 10, 60 * 60)
# Together a free provider's daily allowance. Two pots: using up the first
# with fake sign-ups must not stop anyone from resetting their password.
VERIFY_TOTAL = ratelimit.Limit("email:verify", 100, 24 * 60 * 60)
RESET_TOTAL = ratelimit.Limit("email:reset", 150, 24 * 60 * 60)
LINK_TRIES = ratelimit.Limit("email_link:ip", 30, 15 * 60)

VERIFY_FOR = timedelta(hours=24)
RESET_FOR = timedelta(minutes=30)
# A second request this soon sends nothing: a new link cancels the last one,
# so a stranger could otherwise keep cancelling the owner's.
RESET_AGAIN_AFTER = timedelta(minutes=5)


def confirm_password(db: Session, user: User, password: str) -> None:
    """Ask for the password again, with its own limit on wrong guesses.
    403, not 401: the frontend answers a 401 by renewing the session."""
    user_id, password_hash = user.id, user.password_hash
    ratelimit.enforce(db, REAUTH, user_id)  # commits, so no connection is held while hashing
    try:
        correct = verify_password(password_hash, password)
    except ApiError:  # too busy to check: that wasn't an attempt
        ratelimit.refund(db, REAUTH, str(user_id))
        db.commit()
        raise
    if not correct:
        security_event("reauth_failed", user_id=user_id)
        raise ApiError(status.HTTP_403_FORBIDDEN, "That password isn't right.", "wrong_password")
    ratelimit.refund(db, REAUTH, str(user_id))


def lock_user(db: Session, user_id: int, password_hash: str | None = None) -> User:
    """The account, locked until commit. With a password_hash: only if the
    password is still the one we just checked."""
    stmt = select(User).where(User.id == user_id)
    if password_hash is not None:
        stmt = stmt.where(User.password_hash == password_hash)
    user = db.scalar(stmt.with_for_update().execution_options(populate_existing=True))
    if user is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "Your account just changed. Please try again.")
    return user


# ---------- password and devices ----------


@router.post("/password", response_model=AuthOut)
def change_password(
    body: PasswordChange,
    request: Request,
    response: Response,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Set a new password. Signs every OTHER device out; this one continues
    with the new tokens in the answer."""
    user_id, old_hash = user.id, user.password_hash
    confirm_password(db, user, body.current_password)
    db.commit()
    new_hash = hash_password(body.new_password)
    user = lock_user(db, user_id, old_hash)
    user.password_hash = new_hash
    db.flush()
    db.execute(delete(EmailToken).where(EmailToken.user_id == user_id, EmailToken.purpose == "reset"))
    sessions.end_all(db, user_id)
    db.refresh(user)
    security_event("password_changed", user_id=user_id)
    return sessions.start(db, user, response, request.headers.get("user-agent"))


def describe_device(user_agent: str | None) -> str:
    """ "Chrome on Windows". A rough guess is enough to recognise your own."""
    text = user_agent or ""
    browsers = (("Edg", "Edge"), ("OPR", "Opera"), ("Firefox", "Firefox"), ("Chrome", "Chrome"), ("Safari", "Safari"))
    systems = (
        ("iPhone", "iPhone"),
        ("iPad", "iPad"),
        ("Android", "Android"),
        ("Windows", "Windows"),
        ("Mac OS", "Mac"),
        ("Linux", "Linux"),
    )
    browser = next((name for mark, name in browsers if re.search(rf"\b{mark}", text)), "Unknown browser")
    system = next((name for mark, name in systems if mark in text), None)
    return f"{browser} on {system}" if system else browser


def current_session_id(db: Session, raw: str | None) -> uuid.UUID | None:
    return db.scalar(select(RefreshToken.session_id).where(RefreshToken.token_hash == hash_token(raw))) if raw else None


@router.get("/sessions", response_model=list[SessionOut])
def list_sessions(
    user: User = Depends(get_current_user),
    rm_refresh: str | None = Cookie(default=None),
    db: Session = Depends(get_db),
):
    """Where you are signed in. The last activity is the last token renewal."""
    here = current_session_id(db, rm_refresh)
    tokens = db.scalars(
        select(RefreshToken)
        .where(
            RefreshToken.user_id == user.id,
            RefreshToken.revoked_at.is_(None),
            RefreshToken.expires_at > sessions.now(),
        )
        .order_by(RefreshToken.created_at.desc())
    )
    found = [
        SessionOut(
            id=t.session_id,
            device=describe_device(t.user_agent),
            started_at=t.session_started_at,
            last_active_at=t.created_at,
            current=t.session_id == here,
        )
        for t in tokens
    ]
    return sorted(found, key=lambda s: not s.current)  # this device first


@router.delete("/sessions/{session_id}", status_code=status.HTTP_204_NO_CONTENT)
def end_session(session_id: uuid.UUID, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Sign one device out. It can finish its current 15 minutes; "log out
    everywhere" is immediate."""
    sessions.lock_user(db, user.id)
    sessions.end_one(db, user.id, session_id)
    db.commit()


@router.post("/logout-all", status_code=status.HTTP_204_NO_CONTENT)
def logout_everywhere(response: Response, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """End every session, this one included, immediately."""
    sessions.end_all(db, user.id)
    db.commit()
    sessions.clear_refresh_cookie(response)
    security_event("logged_out_everywhere", user_id=user.id)


@router.post("/delete-account", status_code=status.HTTP_204_NO_CONTENT)
def delete_account(
    body: PasswordConfirm,
    response: Response,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    storage: Storage | None = Depends(get_storage),
):
    """Delete the account and everything that belongs to it, for good.

    ON DELETE CASCADE removes ratings, reviews, diary, watchlist, connections
    and sessions, and the counter triggers correct every film's totals. Two
    things need help: groups they own get a new owner, and the picture is in
    object storage, which the database can't clean up."""
    user_id, password_hash = user.id, user.password_hash
    confirm_password(db, user, body.password)
    group_rules.lock_groups_of(db, user_id)  # before the user row: see there
    user = lock_user(db, user_id, password_hash)
    group_rules.hand_over_or_delete(db, user_id)
    picture = user.avatar_key
    db.execute(delete(User).where(User.id == user_id))
    db.commit()
    # Only after the commit: if deleting had failed, the picture must stay.
    delete_quietly(storage, picture)
    sessions.clear_refresh_cookie(response)
    security_event("account_deleted", user_id=user_id)


# ---------- email links ----------


def require_email() -> None:
    if not mailer.enabled():
        raise ApiError(status.HTTP_503_SERVICE_UNAVAILABLE, "Email isn't set up on this server.", "email_off")


def make_link(db: Session, user_id: int, purpose: str, lasts: timedelta, page: str) -> str:
    """A new single-use link; earlier ones of the same kind stop working.
    The token follows a '#': browsers never send that part to any server, so
    it can't end up in access logs or a Referer header."""
    raw, token_hash = new_token()
    db.execute(delete(EmailToken).where(EmailToken.user_id == user_id, EmailToken.purpose == purpose))
    db.add(EmailToken(token_hash=token_hash, user_id=user_id, purpose=purpose, expires_at=sessions.now() + lasts))
    return f"{settings.public_url.rstrip('/')}/{page}#token={raw}"


def bad_link() -> ApiError:
    return ApiError(status.HTTP_400_BAD_REQUEST, "This link has expired or was already used.", "bad_link")


def use_link(db: Session, raw: str, purpose: str) -> int:
    """The user id, and the link is used up: one atomic DELETE ... RETURNING."""
    user_id = db.scalar(
        delete(EmailToken)
        .where(
            EmailToken.token_hash == hash_token(raw),
            EmailToken.purpose == purpose,
            EmailToken.expires_at > sessions.now(),
        )
        .returning(EmailToken.user_id)
    )
    if user_id is None:
        raise bad_link()
    return user_id


def recently_sent(db: Session, user_id: int) -> bool:
    fresh = sessions.now() + RESET_FOR - RESET_AGAIN_AFTER
    link = select(EmailToken.token_hash).where(
        EmailToken.user_id == user_id, EmailToken.purpose == "reset", EmailToken.expires_at > fresh
    )
    return db.scalar(link.limit(1)) is not None


def room_for_email(db: Session, pot: ratelimit.Limit) -> bool:
    return ratelimit.hit(db, pot, "total") <= pot.max_hits


@router.post("/email/verify-request", status_code=status.HTTP_202_ACCEPTED, dependencies=[Depends(require_email)])
def request_verification(tasks: BackgroundTasks, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Email yourself a verification link."""
    if user.email_verified_at:
        return {"status": "already_verified"}
    ratelimit.enforce(db, EMAILS_PER_USER, user.id)
    if not room_for_email(db, VERIFY_TOTAL):
        db.commit()
        raise ratelimit.too_many(VERIFY_TOTAL)
    link = make_link(db, user.id, "verify", VERIFY_FOR, "verify-email")
    to = user.email
    db.commit()
    tasks.add_task(
        mailer.send,
        to,
        "Confirm your email for ReelMind",
        f"Open this link to confirm your email address:\n\n{link}\n\n"
        "It works once, for 24 hours. If you didn't sign up for ReelMind, ignore this email.",
    )
    return {"status": "sent"}


@router.post("/email/verify", status_code=status.HTTP_204_NO_CONTENT)
def verify_email(body: EmailLink, request: Request, db: Session = Depends(get_db)):
    ratelimit.enforce(db, LINK_TRIES, ratelimit.client_ip(request))
    user_id = use_link(db, body.token, "verify")
    db.execute(update(User).where(User.id == user_id).values(email_verified_at=func.now()))
    db.commit()


@router.post("/password-reset/request", status_code=status.HTTP_202_ACCEPTED, dependencies=[Depends(require_email)])
def request_reset(body: ResetRequest, request: Request, tasks: BackgroundTasks, db: Session = Depends(get_db)):
    """Always the same answer, whether or not the account exists."""
    ratelimit.enforce(db, EMAILS_PER_IP, ratelimit.client_ip(request))
    user_id = db.scalar(select(User.id).where(User.email == body.email))
    if (
        user_id is not None
        # Locked: two requests at once would both find nothing sent yet.
        and sessions.lock_user(db, user_id)
        and not recently_sent(db, user_id)
        # Over this limit: silently nothing. A 429 would reveal the account.
        and ratelimit.hit(db, EMAILS_PER_USER, str(user_id)) <= EMAILS_PER_USER.max_hits
        and room_for_email(db, RESET_TOTAL)
    ):
        link = make_link(db, user_id, "reset", RESET_FOR, "reset-password")
        tasks.add_task(
            mailer.send,
            body.email,
            "Reset your ReelMind password",
            f"Open this link to choose a new password:\n\n{link}\n\n"
            "It works once, for 30 minutes. If you didn't ask for this, ignore this email: nothing has changed.",
        )
        security_event("password_reset_requested", user_id=user_id)
    db.commit()
    return {"status": "ok"}


@router.post("/password-reset/confirm", status_code=status.HTTP_204_NO_CONTENT)
def confirm_reset(body: ResetConfirm, request: Request, db: Session = Depends(get_db)):
    """Choose a new password with the emailed link. Signs every device out."""
    ratelimit.enforce(db, LINK_TRIES, ratelimit.client_ip(request))
    # Made-up tokens stop here, before the expensive hash.
    known = select(EmailToken.user_id).where(
        EmailToken.token_hash == hash_token(body.token),
        EmailToken.purpose == "reset",
        EmailToken.expires_at > sessions.now(),
    )
    if db.scalar(known) is None:
        raise bad_link()
    db.commit()
    new_hash = hash_password(body.new_password)
    user_id = use_link(db, body.token, "reset")
    user = lock_user(db, user_id)
    user.password_hash = new_hash
    # The link arrived in their inbox, which proves the address is theirs.
    user.email_verified_at = user.email_verified_at or sessions.now()
    db.flush()
    sessions.end_all(db, user_id)
    db.commit()
    security_event("password_reset", user_id=user_id)
