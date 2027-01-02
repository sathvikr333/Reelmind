"""Turning two-factor sign-in on and off. (The sign-in step itself is in auth.py.)

A wrong password or code is 403 here, not 401: the frontend answers a 401 by
renewing the session.
"""

import segno
from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy import delete, func, update
from sqlalchemy.orm import Session

from app import emails, flags, jobs, ratelimit, rls, sessions, two_factor
from app.database import get_db
from app.deps import get_current_user
from app.errors import ApiError
from app.models import RecoveryCode, TwoFactor, User
from app.observability import security_event
from app.routers.account import confirm_password
from app.schemas import (
    PasswordConfirm,
    RecoveryCodesOut,
    TwoFactorCode,
    TwoFactorConfirm,
    TwoFactorEnabled,
    TwoFactorSetup,
    TwoFactorStatus,
)

router = APIRouter(prefix="/me/two-factor", tags=["two-factor"], dependencies=[Depends(rls.trusted)])

SETUPS = ratelimit.Limit("two_factor_setup:user", 20, 60 * 60)


def lock_current(db: Session, user_id: int, version: int) -> User:
    """The account, locked until commit, if this sign-in is still good: "log out
    everywhere" or a password change may have happened while we were busy."""
    user = sessions.lock_user(db, user_id)
    if user is None or user.token_version != version:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Not signed in, or the session expired")
    return user


def take_back(db: Session, counted: list) -> None:
    for limit, subject in counted:
        ratelimit.refund(db, limit, subject)


def not_a_guess(db: Session, counted: list, error: ApiError) -> ApiError:
    """Nothing was guessed wrong, so the attempt is taken back."""
    take_back(db, counted)
    db.commit()
    return error


def already_on() -> ApiError:
    return ApiError(status.HTTP_409_CONFLICT, "Two-factor sign-in is already on.", "two_factor_enabled")


def wrong_code(db: Session, user_id: int) -> ApiError:
    db.commit()
    security_event("two_factor_failed", user_id=user_id)
    return ApiError(status.HTTP_403_FORBIDDEN, "That code isn't right.", "wrong_code")


def confirm_both(db: Session, user: User, password: str, code: str) -> int:
    """Password and code, for changing 2FA that is on. Returns the user id,
    with the account locked and the code used up."""
    user_id, version = user.id, user.token_version
    confirm_password(db, user, password)
    db.commit()
    counted = two_factor.tries(user_id, code)
    ratelimit.enforce_all(db, counted)
    lock_current(db, user_id, version)
    if not two_factor.is_enabled(db, user_id):
        error = ApiError(status.HTTP_409_CONFLICT, "Two-factor sign-in isn't on.", "two_factor_not_enabled")
        raise not_a_guess(db, counted, error)
    try:
        correct = two_factor.use_code(db, user_id, code)
    except ApiError as error:  # no key: the code was never looked at
        raise not_a_guess(db, counted, error) from None
    if not correct:
        raise wrong_code(db, user_id)
    take_back(db, counted)
    return user_id


@router.get("", response_model=TwoFactorStatus)
def read_status(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return TwoFactorStatus(
        available=two_factor.available(),
        enabled=two_factor.is_enabled(db, user.id),
        recovery_codes_left=two_factor.recovery_codes_left(db, user.id),
    )


@router.post("/setup", response_model=TwoFactorSetup, dependencies=[Depends(flags.require("two_factor"))])
def setup(
    body: PasswordConfirm,
    response: Response,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """A new secret to put into an authenticator app. Nothing changes until
    /enable proves the app has it."""
    if not two_factor.available():
        raise two_factor.unavailable()
    user_id, username, version = user.id, user.username, user.token_version
    ratelimit.enforce(db, SETUPS, user_id)
    confirm_password(db, user, body.password)
    db.commit()
    lock_current(db, user_id, version)
    if two_factor.is_enabled(db, user_id):
        raise already_on()
    secret = two_factor.new_secret()
    db.execute(delete(TwoFactor).where(TwoFactor.user_id == user_id))  # an unfinished setup
    db.add(TwoFactor(user_id=user_id, secret_encrypted=two_factor.encrypt_secret(user_id, secret)))
    db.commit()
    uri = two_factor.otpauth_uri(secret, username)
    response.headers["Cache-Control"] = "no-store"
    # White behind it: a transparent QR code can't be scanned on a dark page.
    picture = segno.make(uri, micro=False).svg_data_uri(scale=4, light="white")
    return TwoFactorSetup(secret=secret, otpauth_uri=uri, qr_svg=picture)


@router.post("/enable", response_model=TwoFactorEnabled)
def enable(
    body: TwoFactorCode,
    request: Request,
    response: Response,
    queue: jobs.Queue = Depends(jobs.get_queue),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Switch 2FA on. Signs every OTHER device out; this one continues with the
    new tokens in the answer (and the new refresh cookie)."""
    if not two_factor.available():
        raise two_factor.unavailable()
    user_id, version = user.id, user.token_version
    counted = two_factor.tries(user_id, body.code)
    ratelimit.enforce_all(db, counted)
    user = lock_current(db, user_id, version)
    if two_factor.is_enabled(db, user_id):
        raise not_a_guess(db, counted, already_on())
    if db.get(TwoFactor, user_id) is None:
        error = ApiError(status.HTTP_409_CONFLICT, "Start the setup first.", "two_factor_not_set_up")
        raise not_a_guess(db, counted, error)
    try:
        correct = two_factor.use_totp(db, user_id, body.code)
    except ApiError as error:
        raise not_a_guess(db, counted, error) from None
    if not correct:
        raise wrong_code(db, user_id)
    take_back(db, counted)
    db.execute(update(TwoFactor).where(TwoFactor.user_id == user_id).values(enabled_at=func.now()))
    codes = two_factor.new_recovery_codes(db, user_id)
    sessions.end_all(db, user_id)
    db.refresh(user)
    emails.tell_owner(db, user, "two_factor_on", queue)
    security_event("two_factor_enabled", user_id=user_id)
    signed_in = sessions.start(db, user, response, request.headers.get("user-agent"))  # commits
    return TwoFactorEnabled(recovery_codes=codes, **signed_in.model_dump())


@router.post("/disable", status_code=status.HTTP_204_NO_CONTENT)
def disable(
    body: TwoFactorConfirm,
    queue: jobs.Queue = Depends(jobs.get_queue),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    user_id = confirm_both(db, user, body.password, body.code)
    emails.tell_owner(db, user, "two_factor_off", queue)
    db.execute(delete(TwoFactor).where(TwoFactor.user_id == user_id))
    db.execute(delete(RecoveryCode).where(RecoveryCode.user_id == user_id))
    db.commit()
    security_event("two_factor_disabled", user_id=user_id)


@router.post("/recovery-codes", response_model=RecoveryCodesOut)
def replace_recovery_codes(
    body: TwoFactorConfirm,
    response: Response,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    user_id = confirm_both(db, user, body.password, body.code)
    codes = two_factor.new_recovery_codes(db, user_id)
    db.commit()
    security_event("recovery_codes_replaced", user_id=user_id)
    response.headers["Cache-Control"] = "no-store"
    return RecoveryCodesOut(recovery_codes=codes)
