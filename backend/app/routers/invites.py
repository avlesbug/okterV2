"""Admin endpoints for creating and managing friend invite codes."""

from __future__ import annotations

from datetime import datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import require_admin
from app.auth.security import generate_invite_code
from app.db.models import Invite, User, utcnow
from app.db.session import get_db

router = APIRouter(prefix="/api/invites", tags=["invites"])


class CreateInviteIn(BaseModel):
    note: str | None = Field(default=None, max_length=160)
    expires_in_days: int = Field(default=14, ge=1, le=365)


class InviteOut(BaseModel):
    id: int
    code: str
    note: str | None
    used_at: datetime | None
    expires_at: datetime | None
    created_at: datetime


@router.get("", response_model=list[InviteOut])
async def list_invites(
    _: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> list[InviteOut]:
    res = await db.execute(select(Invite).order_by(desc(Invite.created_at)).limit(50))
    return [
        InviteOut(
            id=i.id,
            code=i.code,
            note=i.note,
            used_at=i.used_at,
            expires_at=i.expires_at,
            created_at=i.created_at,
        )
        for i in res.scalars().all()
    ]


@router.post("", response_model=InviteOut, status_code=status.HTTP_201_CREATED)
async def create_invite(
    body: CreateInviteIn,
    admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> InviteOut:
    invite = Invite(
        code=generate_invite_code(),
        note=body.note.strip() if body.note else None,
        created_by_id=admin.id,
        expires_at=utcnow() + timedelta(days=body.expires_in_days),
    )
    db.add(invite)
    await db.commit()
    await db.refresh(invite)
    return InviteOut(
        id=invite.id,
        code=invite.code,
        note=invite.note,
        used_at=invite.used_at,
        expires_at=invite.expires_at,
        created_at=invite.created_at,
    )


@router.delete("/{invite_id}")
async def delete_invite(
    invite_id: int,
    _: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> dict[str, bool]:
    inv = (await db.execute(select(Invite).where(Invite.id == invite_id))).scalar_one_or_none()
    if inv is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Invite not found")
    await db.delete(inv)
    await db.commit()
    return {"ok": True}
