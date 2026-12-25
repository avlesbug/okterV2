"""Workout scheduling endpoints (single date + weekly / every-X-days / monthly recurrence)
with rolling 4-week Garmin Connect calendar sync & automatic top-up."""

from __future__ import annotations

import time
from datetime import date, timedelta
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import get_current_user
from app.db.models import User, WorkoutSchedule
from app.db.session import get_db
from app.garmin.client import (
    GarminNotConnectedError,
    schedule_garmin_workout_dates,
    unschedule_garmin_workouts,
)
from app.schedules.engine import describe_recurrence, expand_schedule_occurrences

router = APIRouter(prefix="/api/schedules", tags=["schedules"])

GARMIN_SYNC_HORIZON_DAYS = 28  # Rolling 4-week window pushed to Garmin Connect
GARMIN_TOPUP_INTERVAL_SEC = 12 * 3600.0  # Auto top-up at most once every 12h per user
_last_topup_monotonic: dict[int, float] = {}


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
    today_iso = today.isoformat()
    upcoming = expand_schedule_occurrences(s, today, today + timedelta(days=366))
    synced_map = s.garmin_synced_dates_json if isinstance(s.garmin_synced_dates_json, dict) else {}
    upcoming_synced = [d for d in synced_map.keys() if d >= today_iso]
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
        "sync_to_garmin": bool(s.sync_to_garmin),
        "garmin_synced_count": len(upcoming_synced),
        "active": s.active,
        "next_occurrence": upcoming[0].isoformat() if upcoming else None,
        "created_at": s.created_at.isoformat(),
    }


def _validate_schedule_body(body: ScheduleIn) -> tuple[list[int] | None, int | None, int | None]:
    today = date.today()
    start = date.fromisoformat(body.start_date)
    if start < today:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Cannot schedule workouts for dates in the past",
        )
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


async def sync_user_schedules_to_garmin(
    db: AsyncSession,
    user_id: int,
    schedule_ids: list[int] | None = None,
    force: bool = False,
) -> dict[str, Any]:
    """Push any missing dates inside the rolling 4-week window [today .. today+28d] to Garmin Connect."""
    now_mono = time.monotonic()
    if not force:
        last = _last_topup_monotonic.get(user_id)
        if last is not None and (now_mono - last) < GARMIN_TOPUP_INTERVAL_SEC:
            return {"pushed_count": 0, "skipped": True, "warning": None}

    stmt = select(WorkoutSchedule).where(
        WorkoutSchedule.user_id == user_id,
        WorkoutSchedule.active.is_(True),
        WorkoutSchedule.sync_to_garmin.is_(True),
        WorkoutSchedule.garmin_workout_id.is_not(None),
    )
    if schedule_ids is not None:
        stmt = stmt.where(WorkoutSchedule.id.in_(schedule_ids))

    res = await db.execute(stmt)
    rules = list(res.scalars().all())
    if not rules:
        if not force:
            _last_topup_monotonic[user_id] = now_mono
        return {"pushed_count": 0, "skipped": False, "warning": None}

    today = date.today()
    horizon_end = today + timedelta(days=GARMIN_SYNC_HORIZON_DAYS)
    prune_before_iso = (today - timedelta(days=7)).isoformat()

    # Collect missing (workout_id, date_str) pairs across all matching rules
    to_push: list[tuple[int, str]] = []
    seen_pairs: set[tuple[int, str]] = set()
    rule_pending: dict[int, list[str]] = {}

    for rule in rules:
        wid = int(rule.garmin_workout_id)  # type: ignore[arg-type]
        synced_map = dict(rule.garmin_synced_dates_json) if isinstance(rule.garmin_synced_dates_json, dict) else {}

        if rule.recurrence_type == "once":
            occ_dates = expand_schedule_occurrences(rule, today, date.fromisoformat(rule.start_date))
        else:
            occ_dates = expand_schedule_occurrences(rule, today, horizon_end)

        pending_for_rule: list[str] = []
        for d in occ_dates:
            d_iso = d.isoformat()
            if d_iso in synced_map:
                continue
            pending_for_rule.append(d_iso)
            pair = (wid, d_iso)
            if pair not in seen_pairs:
                seen_pairs.add(pair)
                to_push.append(pair)
        if pending_for_rule:
            rule_pending[rule.id] = pending_for_rule

    if not to_push:
        _last_topup_monotonic[user_id] = now_mono
        return {"pushed_count": 0, "skipped": False, "warning": None}

    warning: str | None = None
    pushed_count = 0
    try:
        scheduled_results = await schedule_garmin_workout_dates(db, user_id, to_push)
        for rule in rules:
            pending_dates = rule_pending.get(rule.id)
            if not pending_dates:
                continue
            wid = int(rule.garmin_workout_id)  # type: ignore[arg-type]
            synced_map = {
                k: v
                for k, v in (
                    rule.garmin_synced_dates_json.items()
                    if isinstance(rule.garmin_synced_dates_json, dict)
                    else []
                )
                if k >= prune_before_iso
            }
            for d_iso in pending_dates:
                synced_map[d_iso] = scheduled_results.get((wid, d_iso))
                pushed_count += 1
            rule.garmin_synced_dates_json = synced_map
        await db.commit()
        _last_topup_monotonic[user_id] = now_mono
    except GarminNotConnectedError:
        warning = "Saved in Økter, but Garmin Connect is not linked."
    except Exception as exc:
        warning = f"Saved in Økter, but Garmin calendar sync failed: {exc}"

    return {"pushed_count": pushed_count, "skipped": False, "warning": warning}


async def maybe_top_up_garmin_schedules(db: AsyncSession, user_id: int) -> int:
    """Best-effort rolling 4-week top-up invoked on Dashboard / Calendar loads (throttled every 12h)."""
    try:
        res = await sync_user_schedules_to_garmin(db, user_id, force=False)
        return int(res.get("pushed_count") or 0)
    except Exception:
        return 0


@router.get("")
async def list_schedules(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> list[dict[str, Any]]:
    await maybe_top_up_garmin_schedules(db, user.id)
    res = await db.execute(
        select(WorkoutSchedule)
        .where(WorkoutSchedule.user_id == user.id)
        .order_by(desc(WorkoutSchedule.created_at))
    )
    return [_serialize_schedule(s) for s in res.scalars().all()]


@router.post("/sync-garmin")
async def manual_sync_schedules_to_garmin(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    return await sync_user_schedules_to_garmin(db, user.id, force=True)


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_schedule(
    body: ScheduleIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    weekdays, interval_days, day_of_month = _validate_schedule_body(body)
    should_sync = bool(body.sync_to_garmin and body.garmin_workout_id is not None)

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
        sync_to_garmin=should_sync,
        garmin_synced_dates_json={},
        active=True,
    )
    db.add(sched)
    await db.commit()
    await db.refresh(sched)

    garmin_warning: str | None = None
    pushed_count = 0
    if should_sync:
        sync_res = await sync_user_schedules_to_garmin(db, user.id, schedule_ids=[sched.id], force=True)
        garmin_warning = sync_res.get("warning")
        pushed_count = int(sync_res.get("pushed_count") or 0)
        await db.refresh(sched)

    out = _serialize_schedule(sched)
    out["garmin_pushed_now"] = pushed_count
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
    sched.sync_to_garmin = bool(body.sync_to_garmin and body.garmin_workout_id is not None)
    await db.commit()
    await db.refresh(sched)

    if sched.sync_to_garmin:
        await sync_user_schedules_to_garmin(db, user.id, schedule_ids=[sched.id], force=True)
        await db.refresh(sched)

    return _serialize_schedule(sched)


@router.delete("/{schedule_id}")
async def delete_schedule(
    schedule_id: int,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    res = await db.execute(
        select(WorkoutSchedule).where(WorkoutSchedule.id == schedule_id, WorkoutSchedule.user_id == user.id)
    )
    sched = res.scalar_one_or_none()
    if sched is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Schedule not found")

    # Collect all future (today onward) Garmin schedule IDs AND fallback (workout_id, date) pairs
    # so workouts pushed by this rule are always removed from Garmin Connect calendar too —
    # even if a Garmin workoutScheduleId was not stored locally.
    today = date.today()
    today_iso = today.isoformat()
    synced_map = sched.garmin_synced_dates_json if isinstance(sched.garmin_synced_dates_json, dict) else {}

    known_garmin_ids: list[int] = []
    dates_with_id: set[str] = set()
    fallback_matches: list[tuple[int, str]] = []
    seen_fallback: set[tuple[int, str]] = set()

    for d_iso, gid in synced_map.items():
        if d_iso < today_iso:
            continue
        if gid is not None:
            known_garmin_ids.append(int(gid))
            dates_with_id.add(d_iso)
        elif sched.garmin_workout_id is not None:
            pair = (int(sched.garmin_workout_id), d_iso)
            if pair not in seen_fallback:
                seen_fallback.add(pair)
                fallback_matches.append(pair)

    # Also check upcoming dates expanded from the schedule rule (handles rules synced before ID tracking)
    if sched.garmin_workout_id is not None:
        wid = int(sched.garmin_workout_id)
        if sched.recurrence_type == "once":
            end_d = max(today, date.fromisoformat(sched.start_date))
            occ_dates = expand_schedule_occurrences(sched, today, end_d)
        else:
            occ_dates = expand_schedule_occurrences(sched, today, today + timedelta(days=60))
        for d in occ_dates:
            d_iso = d.isoformat()
            if d_iso in dates_with_id:
                continue
            pair = (wid, d_iso)
            if pair not in seen_fallback:
                seen_fallback.add(pair)
                fallback_matches.append(pair)

    unscheduled_count = 0
    warning: str | None = None
    if known_garmin_ids or fallback_matches:
        try:
            unscheduled_count = await unschedule_garmin_workouts(
                db,
                user.id,
                known_garmin_ids,
                fallback_matches=fallback_matches or None,
            )
        except GarminNotConnectedError:
            pass
        except Exception as exc:
            warning = f"Schedule deleted in Økter, but Garmin cleanup failed: {exc}"

    await db.delete(sched)
    await db.commit()
    return {"ok": True, "garmin_unscheduled": unscheduled_count, "warning": warning}
