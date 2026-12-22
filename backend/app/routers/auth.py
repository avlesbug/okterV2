"""Auth endpoints: bootstrap admin, invite-only registration, login, logout, current user."""

from __future__ import annotations

from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import get_current_user, get_optional_user
from app.auth.security import create_access_token, hash_password, verify_password
from app.config import get_settings
from app.db.models import Invite, ProgressionRule, User, utcnow
from app.db.session import get_db
from app.progression.engine import DEFAULT_WEIGHT_TIERS

router = APIRouter(prefix="/api/auth", tags=["auth"])


class UserOut(BaseModel):
    id: int
    email: str
    display_name: str
    is_admin: bool


class AuthStatusOut(BaseModel):
    needs_bootstrap: bool
    user: UserOut | None


class RegisterIn(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)
    display_name: str = Field(min_length=1, max_length=120)
    invite_code: str | None = None


class LoginIn(BaseModel):
    email: EmailStr
    password: str


def _set_session_cookie(response: Response, user_id: int) -> None:
    settings = get_settings()
    token = create_access_token(user_id)
    response.set_cookie(
        key=settings.cookie_name,
        value=token,
        httponly=True,
        secure=settings.cookie_secure or settings.is_production,
        samesite="lax",
        max_age=settings.jwt_expire_days * 86400,
        path="/",
    )


def _user_out(user: User) -> UserOut:
    return UserOut(
        id=user.id,
        email=user.email,
        display_name=user.display_name,
        is_admin=user.is_admin,
    )


@router.get("/status", response_model=AuthStatusOut)
async def auth_status(
    user: User | None = Depends(get_optional_user),
    db: AsyncSession = Depends(get_db),
) -> AuthStatusOut:
    count = (await db.execute(select(func.count(User.id)))).scalar_one()
    return AuthStatusOut(needs_bootstrap=(count == 0), user=_user_out(user) if user else None)


@router.post("/register", response_model=UserOut, status_code=status.HTTP_201_CREATED)
async def register(
    body: RegisterIn,
    response: Response,
    db: AsyncSession = Depends(get_db),
) -> UserOut:
    email_norm = body.email.strip().lower()
    existing = (await db.execute(select(User).where(User.email == email_norm))).scalar_one_or_none()
    if existing is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Email is already registered")

    total_users = (await db.execute(select(func.count(User.id)))).scalar_one()
    is_bootstrap = total_users == 0

    invite: Invite | None = None
    if not is_bootstrap:
        code = (body.invite_code or "").strip()
        if not code:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="An invite code is required to create an account",
            )
        invite = (await db.execute(select(Invite).where(Invite.code == code))).scalar_one_or_none()
        if invite is None or invite.used_at is not None:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Invalid or already used invite code")
        if invite.expires_at is not None:
            exp = invite.expires_at
            if exp.tzinfo is None:
                exp = exp.replace(tzinfo=timezone.utc)
            if exp < datetime.now(timezone.utc):
                raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Invite code has expired")

    user = User(
        email=email_norm,
        password_hash=hash_password(body.password),
        display_name=body.display_name.strip(),
        is_admin=is_bootstrap,
    )
    db.add(user)
    await db.flush()

    # Seed user's default progression rule with weight brackets
    db.add(
        ProgressionRule(
            user_id=user.id,
            garmin_category="",
            garmin_exercise_name="",
            increment_kg=2.5,
            weight_tiers_json=[dict(t) for t in DEFAULT_WEIGHT_TIERS],
            rep_increment_bodyweight=1,
            update_garmin_template=False,
        )
    )

    if invite is not None:
        invite.used_by_id = user.id
        invite.used_at = utcnow()

    await db.commit()
    await db.refresh(user)
    _set_session_cookie(response, user.id)
    return _user_out(user)


@router.post("/login", response_model=UserOut)
async def login(
    body: LoginIn,
    response: Response,
    db: AsyncSession = Depends(get_db),
) -> UserOut:
    email_norm = body.email.strip().lower()
    user = (await db.execute(select(User).where(User.email == email_norm))).scalar_one_or_none()
    if user is None or not verify_password(body.password, user.password_hash):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid email or password")

    _set_session_cookie(response, user.id)
    return _user_out(user)


@router.post("/logout")
async def logout(response: Response) -> dict[str, bool]:
    settings = get_settings()
    response.delete_cookie(key=settings.cookie_name, path="/")
    return {"ok": True}


@router.get("/me", response_model=UserOut)
async def me(user: User = Depends(get_current_user)) -> UserOut:
    return _user_out(user)
