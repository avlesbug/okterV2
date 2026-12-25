"""Workouts & Garmin calendar endpoints."""

from __future__ import annotations

import calendar as cal_mod
from datetime import date
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import get_current_user
from app.db.models import User, WorkoutSchedule, WorkoutTemplate
from app.db.session import get_db
from app.garmin.client import (
    GarminNotConnectedError,
    create_garmin_workout,
    delete_garmin_workout,
    fetch_garmin_calendar,
    fetch_garmin_workout_detail,
    fetch_garmin_workout_draft,
    fetch_garmin_workouts,
    get_connection,
    unschedule_garmin_workouts,
    update_garmin_workout,
)
from app.garmin.workout_builder import GarminWorkoutDraftIn
from app.progression.engine import expand_blocks_to_sets
from app.schedules.engine import expand_schedules_to_calendar_items

router = APIRouter(prefix="/api/workouts", tags=["workouts"])


class TemplateExerciseIn(BaseModel):
    set_type: str = "working"
    garmin_category: str = "UNKNOWN"
    garmin_exercise_name: str = ""
    display_name: str = Field(min_length=1, max_length=160)
    target_reps: int | None = 8
    target_weight_kg: float | None = 0.0
    rest_sec: int = 90
    notes: str | None = None


class TemplateBlockIn(BaseModel):
    type: str = "repeat"  # repeat | single
    rounds: int = Field(default=3, ge=1, le=20)
    label: str | None = None
    exercises: list[TemplateExerciseIn] = Field(min_length=1)


class CreateTemplateIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    description: str | None = None
    sport_type: str = "strength_training"
    blocks: list[TemplateBlockIn] = Field(default_factory=list)


def _serialize_template(t: WorkoutTemplate) -> dict[str, Any]:
    return {
        "id": t.id,
        "garmin_workout_id": t.garmin_workout_id,
        "name": t.name,
        "description": t.description,
        "sport_type": t.sport_type,
        "blocks": t.blocks_json,
        "source": t.source,
        "updated_date": t.updated_at.isoformat(),
    }


def _matches_sport_filter(sport_type: str, filter_key: str) -> bool:
    if filter_key == "all":
        return True
    if filter_key in ("strength", "strength_training"):
        return sport_type == "strength_training"
    if filter_key == "cardio":
        return sport_type != "strength_training"
    return sport_type == filter_key


@router.get("")
async def list_all_workouts(
    sport: str = Query(default="all", description="all | strength | cardio | exact sportTypeKey"),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    local_res = await db.execute(
        select(WorkoutTemplate)
        .where(WorkoutTemplate.user_id == user.id, WorkoutTemplate.source == "local")
        .order_by(desc(WorkoutTemplate.updated_at))
    )
    local_templates = [_serialize_template(t) for t in local_res.scalars().all()]

    garmin_workouts: list[dict[str, Any]] = []
    garmin_error: str | None = None
    conn = await get_connection(db, user.id)
    if conn is not None and conn.status == "connected":
        try:
            garmin_workouts = await fetch_garmin_workouts(db, user.id, limit=100)
        except GarminNotConnectedError:
            pass
        except Exception as exc:
            garmin_error = str(exc)

    if sport != "all":
        local_templates = [w for w in local_templates if _matches_sport_filter(w["sport_type"], sport)]
        garmin_workouts = [w for w in garmin_workouts if _matches_sport_filter(w["sport_type"], sport)]

    return {
        "local_templates": local_templates,
        "garmin_workouts": garmin_workouts,
        "garmin_error": garmin_error,
    }


@router.post("/garmin", status_code=status.HTTP_201_CREATED)
async def create_garmin_workout_route(
    body: GarminWorkoutDraftIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    try:
        created = await create_garmin_workout(db, user.id, body)
    except GarminNotConnectedError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=f"Garmin error: {exc}") from exc
    return created


@router.get("/garmin/{garmin_workout_id}/draft")
async def get_garmin_workout_draft_route(
    garmin_workout_id: int,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    try:
        return await fetch_garmin_workout_draft(db, user.id, garmin_workout_id)
    except GarminNotConnectedError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=f"Garmin error: {exc}") from exc


@router.put("/garmin/{garmin_workout_id}")
async def update_garmin_workout_route(
    garmin_workout_id: int,
    body: GarminWorkoutDraftIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    try:
        return await update_garmin_workout(db, user.id, garmin_workout_id, body)
    except GarminNotConnectedError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=f"Garmin error: {exc}") from exc


@router.delete("/garmin/{garmin_workout_id}")
async def delete_garmin_workout_route(
    garmin_workout_id: int,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, bool]:
    try:
        await delete_garmin_workout(db, user.id, garmin_workout_id)
    except GarminNotConnectedError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=f"Garmin error: {exc}") from exc
    return {"ok": True}


@router.get("/garmin/{garmin_workout_id}")
async def get_garmin_workout_detail(
    garmin_workout_id: int,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    try:
        parsed = await fetch_garmin_workout_detail(db, user.id, garmin_workout_id)
    except GarminNotConnectedError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=f"Garmin error: {exc}") from exc

    preview_sets = await expand_blocks_to_sets(
        db,
        user.id,
        parsed.get("blocks") or [],
        sport_type=parsed.get("sport_type") or "strength_training",
    )
    return {
        **parsed,
        "preview_sets": preview_sets,
    }


@router.get("/calendar")
async def get_calendar(
    year: int | None = Query(default=None, ge=2000, le=2100),
    month: int | None = Query(default=None, ge=1, le=12),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    today = date.today()
    y = year or today.year
    m = month or today.month

    month_start = date(y, m, 1)
    month_end = date(y, m, cal_mod.monthrange(y, m)[1])

    # Expand user's Økter schedules (single-date + recurring) for this month
    sched_res = await db.execute(
        select(WorkoutSchedule).where(WorkoutSchedule.user_id == user.id, WorkoutSchedule.active.is_(True))
    )
    okter_items = expand_schedules_to_calendar_items(list(sched_res.scalars().all()), month_start, month_end)

    conn = await get_connection(db, user.id)
    garmin_connected = conn is not None and conn.status == "connected"
    garmin_items: list[dict[str, Any]] = []
    garmin_error: str | None = None

    if garmin_connected:
        try:
            raw_garmin = await fetch_garmin_calendar(db, user.id, y, m)
            garmin_items = [{**item, "source": "garmin"} for item in raw_garmin]
        except Exception as exc:
            garmin_error = str(exc)

    # Deduplicate if an Økter one-time schedule was also synced to Garmin for the same workout_id + date
    okter_keys = {(i["date"], i["workout_id"]) for i in okter_items if i.get("workout_id") is not None}
    merged = [
        *okter_items,
        *[g for g in garmin_items if (g.get("date"), g.get("workout_id")) not in okter_keys],
    ]
    merged.sort(key=lambda x: (x.get("date") or "", x.get("title") or ""))

    out: dict[str, Any] = {
        "year": y,
        "month": m,
        "items": merged,
        "garmin_connected": garmin_connected,
    }
    if garmin_error:
        out["garmin_error"] = garmin_error
    return out


@router.delete("/calendar/garmin/{scheduled_workout_id}")
async def unschedule_single_garmin_calendar_item(
    scheduled_workout_id: int,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    try:
        removed = await unschedule_garmin_workouts(db, user.id, [scheduled_workout_id])
    except GarminNotConnectedError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=f"Garmin error: {exc}") from exc
    return {"ok": True, "removed": removed}


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_local_template(
    body: CreateTemplateIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    tpl = WorkoutTemplate(
        user_id=user.id,
        name=body.name.strip(),
        description=body.description,
        sport_type=body.sport_type,
        blocks_json=[b.model_dump() for b in body.blocks],
        source="local",
    )
    db.add(tpl)
    await db.commit()
    await db.refresh(tpl)
    return _serialize_template(tpl)


@router.get("/local/{template_id}")
async def get_local_template(
    template_id: int,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    res = await db.execute(
        select(WorkoutTemplate).where(WorkoutTemplate.id == template_id, WorkoutTemplate.user_id == user.id)
    )
    tpl = res.scalar_one_or_none()
    if tpl is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Workout template not found")
    preview_sets = await expand_blocks_to_sets(
        db, user.id, tpl.blocks_json or [], sport_type=tpl.sport_type or "strength_training"
    )
    return {**_serialize_template(tpl), "preview_sets": preview_sets}


@router.put("/local/{template_id}")
async def update_local_template(
    template_id: int,
    body: CreateTemplateIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    res = await db.execute(
        select(WorkoutTemplate).where(WorkoutTemplate.id == template_id, WorkoutTemplate.user_id == user.id)
    )
    tpl = res.scalar_one_or_none()
    if tpl is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Workout template not found")
    tpl.name = body.name.strip()
    tpl.description = body.description
    tpl.sport_type = body.sport_type
    tpl.blocks_json = [b.model_dump() for b in body.blocks]
    await db.commit()
    await db.refresh(tpl)
    return _serialize_template(tpl)


@router.delete("/local/{template_id}")
async def delete_local_template(
    template_id: int,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, bool]:
    res = await db.execute(
        select(WorkoutTemplate).where(WorkoutTemplate.id == template_id, WorkoutTemplate.user_id == user.id)
    )
    tpl = res.scalar_one_or_none()
    if tpl is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Workout template not found")
    await db.delete(tpl)
    await db.commit()
    return {"ok": True}
