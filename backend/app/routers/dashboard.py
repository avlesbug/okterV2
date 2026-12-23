"""Home dashboard endpoint: total workouts, last workout, next calendar workout, active session."""

from __future__ import annotations

import asyncio
from datetime import date, datetime, timedelta, timezone
from typing import Any

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field
from sqlalchemy import desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import get_current_user
from app.db.models import User, WorkoutSchedule, WorkoutSession
from app.db.session import get_db, get_session_factory
from app.garmin.client import (
    GarminNotConnectedError,
    fetch_garmin_dashboard,
    get_cached_garmin_dashboard,
    get_connection,
)
from app.routers.goals import evaluate_user_goals, format_garmin_running_prs
from app.routers.schedules import maybe_top_up_garmin_schedules
from app.schedules.engine import expand_schedules_to_calendar_items

router = APIRouter(prefix="/api/dashboard", tags=["dashboard"])


async def _background_top_up_schedules(user_id: int) -> None:
    try:
        async with get_session_factory()() as bg_db:
            await maybe_top_up_garmin_schedules(bg_db, user_id)
    except Exception:
        pass


class YearlyGoalIn(BaseModel):
    yearly_workout_goal: int | None = Field(default=None, ge=1, le=2000)


@router.put("/goal")
async def set_yearly_workout_goal(
    body: YearlyGoalIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    user.yearly_workout_goal = body.yearly_workout_goal
    await db.commit()
    return {"yearly_workout_goal": user.yearly_workout_goal}


@router.get("")
async def get_dashboard(
    refresh: bool = Query(default=False, description="Force refresh from Garmin Connect"),
    cached_only: bool = Query(
        default=False,
        description="Return local DB + last persisted Garmin snapshot immediately without waiting on Garmin HTTP",
    ),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    # Check active in-progress session in okterV2
    active_res = await db.execute(
        select(WorkoutSession)
        .where(WorkoutSession.user_id == user.id, WorkoutSession.status == "in_progress")
        .order_by(desc(WorkoutSession.started_at))
        .limit(1)
    )
    active_session = active_res.scalar_one_or_none()

    current_year = date.today().year
    year_start = datetime(current_year, 1, 1, tzinfo=timezone.utc)

    # Count current-year local completed sessions not yet synced to Garmin (avoids double-counting)
    unsynced_count = (
        await db.execute(
            select(func.count(WorkoutSession.id)).where(
                WorkoutSession.user_id == user.id,
                WorkoutSession.status == "completed",
                WorkoutSession.started_at >= year_start,
                WorkoutSession.garmin_sync_status.notin_(("synced", "imported")),
            )
        )
    ).scalar_one()

    local_completed_count = (
        await db.execute(
            select(func.count(WorkoutSession.id)).where(
                WorkoutSession.user_id == user.id,
                WorkoutSession.status == "completed",
                WorkoutSession.started_at >= year_start,
                WorkoutSession.garmin_sync_status != "imported",
            )
        )
    ).scalar_one()

    latest_local_res = await db.execute(
        select(WorkoutSession)
        .where(WorkoutSession.user_id == user.id, WorkoutSession.status == "completed")
        .order_by(desc(WorkoutSession.finished_at))
        .limit(1)
    )
    latest_local = latest_local_res.scalar_one_or_none()

    conn = await get_connection(db, user.id)
    garmin_connected = conn is not None and conn.status == "connected"
    garmin_data: dict[str, Any] | None = None
    garmin_error: str | None = None
    garmin_stale = False

    if garmin_connected:
        if cached_only and not refresh:
            cached_snap, is_fresh = get_cached_garmin_dashboard(user.id, conn)
            garmin_data = cached_snap
            garmin_stale = not is_fresh
        else:
            # Kick off rolling 4-week schedule top-up in the background so it never blocks Home load
            asyncio.create_task(_background_top_up_schedules(user.id))
            try:
                garmin_data = await fetch_garmin_dashboard(db, user.id, force_refresh=refresh)
                garmin_stale = False
            except GarminNotConnectedError:
                garmin_connected = False
            except Exception as exc:
                garmin_error = str(exc)
                # Fall back to last persisted Garmin snapshot if live refresh fails
                garmin_data, _ = get_cached_garmin_dashboard(user.id, conn)
                garmin_stale = True

    garmin_total = garmin_data["total_activities"] if garmin_data else 0
    total_workouts = garmin_total + unsynced_count if garmin_data is not None else local_completed_count

    last_workout: dict[str, Any] | None = None
    if garmin_data and garmin_data.get("last_activity"):
        act = garmin_data["last_activity"]
        last_workout = {
            "source": "garmin",
            "id": act["activity_id"],
            "name": act["name"],
            "sport_type": act["sport_type"],
            "date": act["start_time_local"],
            "duration_sec": act["duration_sec"],
            "distance_m": act["distance_m"],
            "calories": act["calories"],
            "average_hr": act["average_hr"],
            "total_reps": act["total_reps"],
        }
    elif latest_local is not None:
        started = (
            latest_local.started_at
            if latest_local.started_at.tzinfo is not None
            else latest_local.started_at.replace(tzinfo=timezone.utc)
        )
        finished = (
            (
                latest_local.finished_at
                if latest_local.finished_at.tzinfo is not None
                else latest_local.finished_at.replace(tzinfo=timezone.utc)
            )
            if latest_local.finished_at
            else None
        )
        dur = int((finished - started).total_seconds()) if finished else None
        last_workout = {
            "source": "local",
            "id": latest_local.id,
            "name": latest_local.name,
            "sport_type": "strength_training",
            "date": (finished or started).isoformat(),
            "duration_sec": dur,
            "distance_m": None,
            "calories": None,
            "average_hr": None,
            "total_reps": None,
        }

    # Merge upcoming Økter schedules (next 60 days) with Garmin upcoming calendar
    today = date.today()
    sched_res = await db.execute(
        select(WorkoutSchedule).where(WorkoutSchedule.user_id == user.id, WorkoutSchedule.active.is_(True))
    )
    okter_upcoming = expand_schedules_to_calendar_items(
        list(sched_res.scalars().all()), today, today + timedelta(days=60)
    )
    garmin_upcoming = [{**i, "source": "garmin"} for i in (garmin_data.get("upcoming_calendar", []) if garmin_data else [])]
    okter_keys = {(i["date"], i["workout_id"]) for i in okter_upcoming if i.get("workout_id") is not None}
    merged_upcoming = [
        *okter_upcoming,
        *[g for g in garmin_upcoming if (g.get("date"), g.get("workout_id")) not in okter_keys],
    ]
    merged_upcoming.sort(
        key=lambda x: (x.get("date") or "9999-99-99", 0 if x.get("item_type") == "workout" else 1)
    )
    next_workout = next((i for i in merged_upcoming if i.get("item_type") == "workout"), None)
    if next_workout is None and merged_upcoming:
        next_workout = merged_upcoming[0]

    garmin_prs = (garmin_data.get("personal_records") or {}) if garmin_data else {}
    evaluated_goals = await evaluate_user_goals(db, user.id, garmin_prs)

    return {
        "year": current_year,
        "garmin_connected": garmin_connected,
        "garmin_stale": garmin_stale,
        "garmin_display_name": conn.garmin_display_name if conn else None,
        "garmin_error": garmin_error,
        "total_workouts": total_workouts,
        "yearly_workout_goal": user.yearly_workout_goal,
        "garmin_total_workouts": garmin_total,
        "app_completed_workouts": local_completed_count,
        "last_workout": last_workout,
        "next_workout": next_workout,
        "upcoming_calendar": merged_upcoming[:12],
        "goals": evaluated_goals,
        "garmin_running_prs": format_garmin_running_prs(garmin_prs),
        "active_session": (
            {
                "id": active_session.id,
                "name": active_session.name,
                "started_at": (
                    active_session.started_at
                    if active_session.started_at.tzinfo is not None
                    else active_session.started_at.replace(tzinfo=timezone.utc)
                ).isoformat(),
                "garmin_workout_id": active_session.garmin_workout_id,
            }
            if active_session
            else None
        ),
    }
