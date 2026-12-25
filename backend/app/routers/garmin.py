"""Garmin Connect account linking (with MFA) and exercise catalog endpoints."""

from __future__ import annotations

from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import get_current_user
from app.db.models import User
from app.db.session import get_db
from app.garmin.client import (
    complete_garmin_mfa,
    disconnect_garmin,
    get_connection,
    start_garmin_connect,
)
from app.garmin.exercises import get_exercise_catalog, search_exercises

router = APIRouter(prefix="/api/garmin", tags=["garmin"])


class GarminStatusOut(BaseModel):
    status: str  # disconnected | pending_mfa | connected | error
    garmin_display_name: str | None = None
    mfa_method: str | None = None
    last_error: str | None = None
    last_synced_at: datetime | None = None


class GarminConnectIn(BaseModel):
    email: str = Field(min_length=3)
    password: str = Field(min_length=1)


class GarminMfaIn(BaseModel):
    code: str = Field(min_length=4, max_length=16)


class ExerciseCatalogItemOut(BaseModel):
    category: str
    exercise_name: str
    display_name: str


@router.get("/status", response_model=GarminStatusOut)
async def garmin_status(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> GarminStatusOut:
    conn = await get_connection(db, user.id)
    if conn is None:
        return GarminStatusOut(status="disconnected")
    return GarminStatusOut(
        status=conn.status,
        garmin_display_name=conn.garmin_display_name,
        mfa_method=conn.mfa_method,
        last_error=conn.last_error,
        last_synced_at=conn.last_synced_at,
    )


@router.post("/connect", response_model=GarminStatusOut)
async def garmin_connect(
    body: GarminConnectIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> GarminStatusOut:
    try:
        res = await start_garmin_connect(db, user.id, body.email.strip(), body.password)
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    return GarminStatusOut(
        status="pending_mfa" if res.status == "needs_mfa" else "connected",
        garmin_display_name=res.display_name,
        mfa_method=res.mfa_method,
    )


@router.post("/mfa", response_model=GarminStatusOut)
async def garmin_mfa(
    body: GarminMfaIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> GarminStatusOut:
    try:
        res = await complete_garmin_mfa(db, user.id, body.code)
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    return GarminStatusOut(
        status="connected",
        garmin_display_name=res.display_name,
    )


@router.post("/disconnect")
async def garmin_disconnect(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, bool]:
    await disconnect_garmin(db, user.id)
    return {"ok": True}


@router.get("/exercises/catalog", response_model=list[ExerciseCatalogItemOut])
async def get_full_exercise_catalog(
    response: Response,
    _: User = Depends(get_current_user),
) -> list[ExerciseCatalogItemOut]:
    response.headers["Cache-Control"] = "private, max-age=86400"
    return [
        ExerciseCatalogItemOut(
            category=i.category,
            exercise_name=i.exercise_name,
            display_name=i.display_name,
        )
        for i in get_exercise_catalog()
    ]


@router.get("/exercises", response_model=list[ExerciseCatalogItemOut])
async def list_exercises(
    q: str = Query(default="", max_length=80),
    category: str = Query(default="", max_length=60),
    limit: int = Query(default=40, ge=1, le=100),
    _: User = Depends(get_current_user),
) -> list[ExerciseCatalogItemOut]:
    items = search_exercises(query=q, category=category, limit=limit)
    return [
        ExerciseCatalogItemOut(
            category=i.category,
            exercise_name=i.exercise_name,
            display_name=i.display_name,
        )
        for i in items
    ]
