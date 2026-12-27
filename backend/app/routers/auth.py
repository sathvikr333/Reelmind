"""Accounts: register, log in, refresh, log out, and "who am I".

How a session works:
1. Register or log in -> the response body has a short-lived ACCESS token
   (JWT, 15 min) and the response sets a REFRESH token cookie (30 days,
   httpOnly so JavaScript can't read it, path /auth so it is only sent here).
2. The frontend keeps the access token in memory and sends it as
   "Authorization: Bearer ..." on API calls.
3. When it expires (or after a page reload, when memory is empty), the
   frontend calls POST /auth/refresh; the cookie goes along automatically and
   a new pair comes back. The old refresh token is revoked: rotation.
4. Log out revokes the refresh token and deletes the cookie.
"""

from datetime import timedelta

from fastapi import APIRouter, Cookie, Depends, HTTPException, Request, Response, status
from sqlalchemy import func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app import ratelimit, sessions
from app.database import get_db
from app.deps import get_current_user
from app.errors import ApiError
from app.models import RefreshToken, User
from app.observability import security_event
from app.schemas import AuthOut, LoginIn, RegisterIn, UserOut
from app.security import hash_password, hash_token, needs_rehash, verify_password

router = APIRouter(tags=["auth"])

# Two tabs that reload at the same moment both send the same refresh token.
# The second arrives just after the first used it up. Within this window
# that's treated as a race, not as theft.
REUSE_GRACE = timedelta(seconds=30)

# Password guessing limits (failed logins in a 15-minute window):
#   one IP trying one account   -> email+ip (10)
#   one IP trying many accounts -> ip (100; offices share an IP)
WINDOW = 15 * 60
LOGIN_EMAIL_IP = ratelimit.Limit("login:email_ip", 10, WINDOW)
LOGIN_IP = ratelimit.Limit("login:ip", 100, WINDOW)
#   many IPs trying one account -> email (50). Reaching this must NOT block the
# account: anyone who knows your email could then lock you out for good, just
# by failing on purpose. Instead every IP gets fewer tries: the owner still
# gets in, and a botnet is slowed to a crawl.
LOGIN_EMAIL = ratelimit.Limit("login:email", 50, WINDOW)
TRIES_PER_IP_UNDER_ATTACK = 3
# Signing in successfully costs something too: a slow hash and a new session.
# Without this one account could fill the database and keep the hashing busy.
SIGN_INS = ratelimit.Limit("login_ok:user", 30, WINDOW)
# A page renews its session on every reload and every 15 minutes. Each time
# leaves a row behind, so there is a limit no person reaches.
REFRESHES = ratelimit.Limit("refresh:user", 1000, 24 * 60 * 60)
REGISTER_LIMIT = ratelimit.Limit("register:ip", 20, 60 * 60)  # sign-ups per IP per hour


@router.post("/auth/register", response_model=AuthOut, status_code=status.HTTP_201_CREATED)
def register(body: RegisterIn, request: Request, response: Response, db: Session = Depends(get_db)):
    """Create an account and sign it in."""
    ratelimit.enforce(db, REGISTER_LIMIT, ratelimit.client_ip(request))  # failed attempts count too
    # Usernames are compared ignoring case, so "Alice" can't impersonate "alice".
    if db.scalar(select(User.id).where(func.lower(User.username) == body.username.lower())):
        raise HTTPException(status.HTTP_409_CONFLICT, "That username is taken.")
    if db.scalar(select(User.id).where(User.email == body.email)):
        raise HTTPException(status.HTTP_409_CONFLICT, "That email is already registered. Try logging in.")
    db.commit()  # give the connection back: hashing is slow and may queue

    user = User(username=body.username, email=body.email, password_hash=hash_password(body.password))
    db.add(user)
    try:
        db.flush()  # INSERT now, so a duplicate fails here...
    except IntegrityError:
        # ...e.g. two sign-ups with the same email in the same instant: both
        # passed the checks above, and the UNIQUE constraint stops the second.
        db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, "That username or email is already registered.")
    security_event("registered", user_id=user.id)
    return sessions.start(db, user, response, request.headers.get("user-agent"))


def take_back(db: Session, counted) -> None:
    for limit, subject in counted:
        ratelimit.refund(db, limit, subject)


@router.post("/auth/login", response_model=AuthOut)
def login(body: LoginIn, request: Request, response: Response, db: Session = Depends(get_db)):
    ip = ratelimit.client_ip(request)
    # Each attempt is counted BEFORE the password check and taken back if it
    # was right. Checking first and counting after would let a hundred
    # simultaneous guesses all pass the check before any is counted.
    counted = ((LOGIN_IP, ip), (LOGIN_EMAIL_IP, f"{body.email}|{ip}"), (LOGIN_EMAIL, body.email))
    if ratelimit.hit(db, *counted[0]) > LOGIN_IP.max_hits:
        # Stop here: counting every made-up email of a blocked address would
        # let it add rows for ever.
        db.commit()
        security_event("login_blocked", ip=ip, under_attack=False)
        raise ratelimit.too_many(LOGIN_IP)
    pair_hits, email_hits = [ratelimit.hit(db, limit, subject) for limit, subject in counted[1:]]
    db.commit()  # counts stay whatever happens next, and the connection is free
    under_attack = email_hits > LOGIN_EMAIL.max_hits
    allowed = TRIES_PER_IP_UNDER_ATTACK if under_attack else LOGIN_EMAIL_IP.max_hits
    # Over the limit, even the right password waits, or guessing could go on.
    if pair_hits > allowed:
        security_event("login_blocked", ip=ip, under_attack=under_attack)
        raise ratelimit.too_many(LOGIN_EMAIL_IP)

    user = db.scalar(select(User).where(User.email == body.email))
    user_id, password_hash = (user.id, user.password_hash) if user else (None, None)
    # Only signing in successfully counts here, so nobody else can use it up.
    if user_id and ratelimit.count(db, SIGN_INS, str(user_id)) >= SIGN_INS.max_hits:
        db.commit()
        raise ratelimit.too_many(SIGN_INS)
    db.commit()  # no connection is held while hashing
    # The slow check runs even when the user doesn't exist, and the message is
    # the same either way: neither the time nor the text reveals which emails
    # have accounts.
    try:
        correct = verify_password(password_hash, body.password)
    except ApiError:  # too busy to check: that wasn't an attempt
        take_back(db, counted)
        db.commit()
        raise
    if not correct:
        security_event("login_failed", ip=ip, via=ratelimit.ip_source(request), user_id=user_id)
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Incorrect email or password.")

    # Hashing settings got stronger since this hash was made? Upgrade it now,
    # the only moment we have the plain password.
    stronger = hash_password(body.password) if needs_rehash(password_hash) else None
    # Read again: the password may have been changed, or the account deleted,
    # while we were hashing.
    user = db.scalar(
        select(User).where(User.id == user_id, User.password_hash == password_hash).with_for_update(key_share=True)
    )
    if user is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Incorrect email or password.")
    if stronger:
        user.password_hash = stronger
    take_back(db, counted)
    # Counted with the account locked, so many at once can't all slip past.
    if ratelimit.hit(db, SIGN_INS, str(user.id)) > SIGN_INS.max_hits:
        db.commit()
        raise ratelimit.too_many(SIGN_INS)
    return sessions.start(db, user, response, request.headers.get("user-agent"))


@router.post("/auth/refresh", response_model=AuthOut)
def refresh(
    request: Request,
    response: Response,
    rm_refresh: str | None = Cookie(default=None),
    db: Session = Depends(get_db),
):
    """Swap a valid refresh cookie for a new access token AND a new refresh
    token. Called after a page reload and whenever the access token expires.

    401 = signed out. 409 `refresh_superseded` = another tab exchanged this
    token a moment ago; the browser already has the new cookie, so try again."""
    expired = HTTPException(status.HTTP_401_UNAUTHORIZED, "Session expired. Please log in again.")
    if not rm_refresh:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Not signed in.")
    token_hash = hash_token(rm_refresh)
    # Two simultaneous requests with one cookie (in any process) take turns
    # here: the second then finds the token used up. One winner, always.
    user = sessions.lock_user(db, sessions.owner_of(token_hash))
    if user is None:
        raise expired
    if ratelimit.hit(db, REFRESHES, str(user.id)) > REFRESHES.max_hits:
        db.commit()
        raise ratelimit.too_many(REFRESHES)  # not a 401: the session is still good
    used = db.execute(
        update(RefreshToken)
        .where(
            RefreshToken.token_hash == token_hash,
            RefreshToken.revoked_at.is_(None),
            RefreshToken.expires_at > sessions.now(),
        )
        .values(revoked_at=sessions.now(), replaced=True)
        .returning(RefreshToken.session_id, RefreshToken.session_started_at)
    ).first()
    if used:
        return sessions.start(
            db,
            user,
            response,
            request.headers.get("user-agent"),
            session_id=used.session_id,
            started_at=used.session_started_at,
        )

    token = db.scalar(select(RefreshToken).where(RefreshToken.token_hash == token_hash))
    if token is None or token.expires_at <= sessions.now() or not token.replaced:
        raise expired
    if sessions.now() - token.revoked_at <= REUSE_GRACE:
        raise ApiError(status.HTTP_409_CONFLICT, "Another tab just renewed this session.", "refresh_superseded")
    # Is the session this token belonged to over? Then the copy is worthless,
    # and acting on it would let whoever holds it sign the owner out for ever.
    live = select(RefreshToken.id).where(RefreshToken.session_id == token.session_id, RefreshToken.revoked_at.is_(None))
    if db.scalar(live.limit(1)) is None:
        raise expired
    # A token that was exchanged long ago is being used again: someone holds a
    # copy. End every session of this user (they log in again; the thief's
    # copy dies too).
    user_id = token.user_id
    sessions.end_all(db, user_id)
    db.commit()
    security_event("refresh_token_reused", level=30, user_id=user_id, ip=ratelimit.client_ip(request))
    raise expired


@router.post("/auth/logout", status_code=status.HTTP_204_NO_CONTENT)
def logout(response: Response, rm_refresh: str | None = Cookie(default=None), db: Session = Depends(get_db)):
    """End this browser's session. Safe to call when already logged out."""
    # The cookie is only deleted if it was sent. A form on another website can
    # post here, but without the cookie (SameSite); answering that with
    # "delete it" would let any website sign you out.
    if rm_refresh:
        sessions.clear_refresh_cookie(response)
        # The whole session, not only this token: another tab may have
        # exchanged it a moment ago, and that newer token must die too.
        token_hash = hash_token(rm_refresh)
        user = sessions.lock_user(db, sessions.owner_of(token_hash))
        if user:
            sessions.end_one(
                db, user.id, db.scalar(select(RefreshToken.session_id).where(RefreshToken.token_hash == token_hash))
            )
        db.commit()
    # This tab's access token can't be revoked on its own; it dies within 15
    # minutes, and the frontend forgets it immediately.


@router.get("/users/me", response_model=UserOut)
def me(user: User = Depends(get_current_user)):
    return user
