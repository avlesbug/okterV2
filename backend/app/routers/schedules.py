"""Workout scheduling endpoints (single date + weekly / every-X-days / monthly recurrence)."""

from __future__ import annotations

from datetime import date, timedelta
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import get_current_user
from app.db.models import User, WorkoutSchedule
from app.db.session import get_db
from app.garmin.client import schedule_garmin_workout
from app.schedules.engine import describe_recurrence, expand_schedule_occurrences

router = APIRouter(prefix="/api/schedules", tags=["schedules"])


class ScheduleIn(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    sport_type: str = "strength_training"
    garmin_workout_id: int | None = None
    template_id: int | None = None
    recurrence_type: Literal["once", "weekly", "every_x_days", "monthly"] = "once"
    start_date: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    end_date: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    weekdays: list[int] | None = None  # 0=Mon .. 6=Sun
    interval_days: int | None = Field(default=None, ge=1, le=365)
    day_of_month: int | None = Field(default=None, ge=1, le=31)
    sync_to_garmin: bool = False


def _serialize_schedule(s: WorkoutSchedule) -> dict[str, Any]:
    today = date.today()
    upcoming = expand_schedule_occurrences(s, today, today + timedelta(days=366))
    return {
        "id": s.id,
        "title": s.title,
        "sport_type": s.sport_type,
        "garmin_workout_id": s.garmin_workout_id,
        "template_id": s.template_id,
        "recurrence_type": s.recurrence_type,
        "recurrence_label": describe_recurrence(s),
        "start_date": s.start_date,
        "end_date": s.end_date,
        "weekdays": s.weekdays_json,
        "interval_days": s.interval_days,
        "day_of_month": s.day_of_month,
        "active": s.active,
        "next_occurrence": upcoming[0].isoformat() if upcoming else None,
        "created_at": s.created_at.isoformat(),
    }


def _validate_schedule_body(body: ScheduleIn) -> tuple[list[int] | None, int | None, int | None]:
    start = date.fromisoformat(body.start_date)
    if body.end_date:
        end = date.fromisoformat(body.end_date)
        if end < start:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="end_date cannot be before start_date",
            )

    weekdays: list[int] | None = None
    interval_days: int | None = None
    day_of_month: int | None = None

    if body.recurrence_type == "weekly":
        clean_days = sorted({int(d) for d in (body.weekdays or []) if 0 <= int(d) <= 6})
        weekdays = clean_days if clean_days else [start.weekday()]
    elif body.recurrence_type == "every_x_days":
        interval_days = max(1, int(body.interval_days or 2))
    elif body.recurrence_type == "monthly":
        day_of_month = max(1, min(31, int(body.day_of_month or start.day)))

    return weekdays, interval_days, day_of_month


@router.get("")
async def list_schedules(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> list[dict[str, Any]]:
    res = await db.execute(
        select(WorkoutSchedule)
        .where(WorkoutSchedule.user_id == user.id)
        .order_by(desc(WorkoutSchedule.created_at))
    )
    return [_serialize_schedule(s) for s in res.scalars().all()]


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_schedule(
    body: ScheduleIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    weekdays, interval_days, day_of_month = _validate_schedule_body(body)

    sched = WorkoutSchedule(
        user_id=user.id,
        title=body.title.strip(),
        sport_type=body.sport_type,
        garmin_workout_id=body.garmin_workout_id,
        template_id=body.template_id,
        recurrence_type=body.recurrence_type,
        start_date=body.start_date,
        end_date=body.end_date,
        weekdays_json=weekdays,
        interval_days=interval_days,
        day_of_month=day_of_month,
        active=True,
    )
    db.add(sched)
    await db.commit()
    await db.refresh(sched)

    garmin_warning: str | None = None
    if body.sync_to_garmin and body.recurrence_type == "once" and body.garmin_workout_id is not None:
        try:
            await schedule_garmin_workout(db, user.id, body.garmin_workout_id, body.start_date)
        except Exception as exc:
            garmin_warning = f"Saved in Økter, but Garmin calendar sync failed: {exc}"

    out = _serialize_schedule(sched)
    if garmin_warning:
        out["garmin_warning"] = garmin_warning
    return out


@router.put("/{schedule_id}")
async def update_schedule(
    schedule_id: int,
    body: ScheduleIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    res = await db.execute(
        select(WorkoutSchedule).where(WorkoutSchedule.id == schedule_id, WorkoutSchedule.user_id == user.id)
    )
    sched = res.scalar_one_or_none()
    if sched is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Schedule not found")

    weekdays, interval_days, day_of_month = _validate_schedule_body(body)
    sched.title = body.title.strip()
    sched.sport_type = body.sport_type
    sched.garmin_workout_id = body.garmin_workout_id
    sched.template_id = body.template_id
    sched.recurrence_type = body.recurrence_type
    sched.start_date = body.start_date
    sched.end_date = body.end_date
    sched.weekdays_json = weekdays
    sched.interval_days = interval_days
    sched.day_of_month = day_of_month
    await db.commit()
    await db.refresh(sched)
    return _serialize_schedule(sched)


@router.delete("/{schedule_id}")
async def delete_schedule(
    schedule_id: int,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, bool]:
    res = await db.execute(
        select(WorkoutSchedule).where(WorkoutSchedule.id == schedule_id, WorkoutSchedule.user_id == user.id)
    )
    sched = res.scalar_one_or_none()
    if sched is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Schedule not found")
    await db.delete(sched)
    await db.commit()
    return {"ok": True}
