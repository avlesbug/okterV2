"""Workout session lifecycle (start, log sets, finish + Garmin FIT sync) and progression rules."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.auth.dependencies import get_current_user
from app.db.models import ProgressionRule, SessionSet, User, WorkoutSession, WorkoutTemplate, utcnow
from app.db.session import get_db
from app.garmin.client import (
    GarminNotConnectedError,
    fetch_garmin_workout_detail,
    get_connection,
    upload_session_to_garmin,
)
from app.garmin.exercises import format_exercise_label
from app.garmin.fit_builder import FitSetInput
from app.progression.engine import DEFAULT_WEIGHT_TIERS, expand_blocks_to_sets, normalize_weight_tiers

router = APIRouter(tags=["sessions"])


class StartSessionIn(BaseModel):
    garmin_workout_id: int | None = None
    template_id: int | None = None
    name: str | None = Field(default=None, max_length=200)
    sport_type: str | None = None
    scheduled_date: str | None = None
    blocks: list[dict[str, Any]] | None = None


class SessionSetIn(BaseModel):
    block_index: int = 0
    block_label: str | None = None
    round_index: int = 0
    total_rounds: int = 1
    order_index: int = 0
    set_type: str = "working"
    garmin_category: str = "UNKNOWN"
    garmin_exercise_name: str = ""
    display_name: str = Field(min_length=1, max_length=160)
    target_type: str = "reps"
    target_duration_sec: int | None = None
    target_distance_m: float | None = None
    target_summary: str | None = None
    target_reps: int | None = None
    actual_reps: int | None = None
    target_weight_kg: float | None = None
    actual_weight_kg: float | None = None
    progression_note: str | None = None
    duration_sec: int = 40
    rest_sec: int = 90
    completed: bool = False
    completed_at: datetime | None = None


class SyncSetsIn(BaseModel):
    name: str | None = None
    notes: str | None = None
    sets: list[SessionSetIn]


class FinishSessionIn(BaseModel):
    name: str | None = None
    notes: str | None = None
    sport_type: str | None = None
    sets: list[SessionSetIn] | None = None
    total_distance_km: float | None = Field(default=None, ge=0, le=500)
    total_duration_sec: int | None = Field(default=None, ge=1, le=86400)
    sync_to_garmin: bool = True


class WeightTierIn(BaseModel):
    max_weight_kg: float | None = Field(default=None, gt=0, le=1000)
    increment_kg: float = Field(ge=0.25, le=25.0)


class ProgressionRuleIn(BaseModel):
    garmin_category: str = ""
    garmin_exercise_name: str = ""
    increment_kg: float = Field(default=2.5, ge=0.25, le=25.0)
    weight_tiers: list[WeightTierIn] | None = None
    rep_increment_bodyweight: int = Field(default=1, ge=1, le=10)
    update_garmin_template: bool = False


def _ensure_utc(dt: datetime) -> datetime:
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)


def _serialize_set(s: SessionSet) -> dict[str, Any]:
    return {
        "id": s.id,
        "block_index": s.block_index,
        "block_label": s.block_label,
        "round_index": s.round_index,
        "total_rounds": s.total_rounds,
        "order_index": s.order_index,
        "set_type": s.set_type,
        "garmin_category": s.garmin_category,
        "garmin_exercise_name": s.garmin_exercise_name,
        "display_name": s.display_name,
        "target_type": s.target_type,
        "target_duration_sec": s.target_duration_sec,
        "target_distance_m": s.target_distance_m,
        "target_summary": s.target_summary,
        "target_reps": s.target_reps,
        "actual_reps": s.actual_reps,
        "target_weight_kg": s.target_weight_kg,
        "actual_weight_kg": s.actual_weight_kg,
        "progression_note": s.progression_note,
        "duration_sec": s.duration_sec,
        "rest_sec": s.rest_sec,
        "completed": s.completed,
        "completed_at": _ensure_utc(s.completed_at).isoformat() if s.completed_at else None,
    }


def _serialize_session(sess: WorkoutSession, include_sets: bool = True) -> dict[str, Any]:
    completed_sets = [s for s in sess.sets if s.completed]
    total_reps = sum(s.actual_reps or 0 for s in completed_sets)
    total_volume_kg = round(
        sum((s.actual_reps or 0) * (s.actual_weight_kg or 0.0) for s in completed_sets), 1
    )
    started = _ensure_utc(sess.started_at)
    ended = _ensure_utc(sess.finished_at) if sess.finished_at else utcnow()
    duration_sec = int((ended - started).total_seconds())
    out: dict[str, Any] = {
        "id": sess.id,
        "template_id": sess.template_id,
        "garmin_workout_id": sess.garmin_workout_id,
        "scheduled_date": sess.scheduled_date,
        "sport_type": sess.sport_type,
        "name": sess.name,
        "notes": sess.notes,
        "started_at": started.isoformat(),
        "finished_at": _ensure_utc(sess.finished_at).isoformat() if sess.finished_at else None,
        "duration_sec": max(0, duration_sec),
        "status": sess.status,
        "garmin_sync_status": sess.garmin_sync_status,
        "garmin_activity_id": sess.garmin_activity_id,
        "garmin_sync_error": sess.garmin_sync_error,
        "completed_set_count": len(completed_sets),
        "total_set_count": len(sess.sets),
        "total_reps": total_reps,
        "total_volume_kg": total_volume_kg,
    }
    if include_sets:
        out["sets"] = [_serialize_set(s) for s in sess.sets]
    return out


async def _load_user_session(db: AsyncSession, user_id: int, session_id: int) -> WorkoutSession:
    res = await db.execute(
        select(WorkoutSession)
        .options(selectinload(WorkoutSession.sets))
        .where(WorkoutSession.id == session_id, WorkoutSession.user_id == user_id)
    )
    sess = res.scalar_one_or_none()
    if sess is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Workout session not found")
    return sess


def _replace_session_sets(sess: WorkoutSession, sets_in: list[SessionSetIn]) -> None:
    sess.sets.clear()
    for idx, item in enumerate(sets_in):
        sess.sets.append(
            SessionSet(
                block_index=item.block_index,
                block_label=item.block_label,
                round_index=item.round_index,
                total_rounds=item.total_rounds,
                order_index=idx,
                set_type=item.set_type,
                garmin_category=(item.garmin_category or "UNKNOWN").strip().upper(),
                garmin_exercise_name=(item.garmin_exercise_name or "").strip().upper(),
                display_name=item.display_name.strip(),
                target_type=item.target_type or "reps",
                target_duration_sec=item.target_duration_sec,
                target_distance_m=item.target_distance_m,
                target_summary=item.target_summary,
                target_reps=item.target_reps,
                actual_reps=item.actual_reps,
                target_weight_kg=item.target_weight_kg,
                actual_weight_kg=item.actual_weight_kg,
                progression_note=item.progression_note,
                duration_sec=max(5, int(item.duration_sec or 40)),
                rest_sec=max(0, int(item.rest_sec or 0)),
                completed=item.completed,
                completed_at=item.completed_at or (utcnow() if item.completed else None),
            )
        )


async def _sync_session_to_garmin(
    db: AsyncSession,
    user_id: int,
    sess: WorkoutSession,
    override_total_distance_m: float | None = None,
    override_total_duration_sec: int | None = None,
) -> None:
    completed_sets = [s for s in sorted(sess.sets, key=lambda x: x.order_index) if s.completed]
    if not completed_sets:
        sess.garmin_sync_status = "not_synced"
        sess.garmin_sync_error = "No completed sets to sync"
        await db.commit()
        return

    conn = await get_connection(db, user_id)
    if conn is None or conn.status != "connected":
        sess.garmin_sync_status = "not_synced"
        sess.garmin_sync_error = "Garmin Connect is not linked"
        await db.commit()
        return

    fit_inputs = [
        FitSetInput(
            garmin_category=s.garmin_category,
            garmin_exercise_name=s.garmin_exercise_name,
            reps=s.actual_reps if s.actual_reps is not None else (s.target_reps or 0),
            weight_kg=s.actual_weight_kg if s.actual_weight_kg is not None else s.target_weight_kg,
            duration_sec=s.duration_sec,
            rest_sec=s.rest_sec,
            distance_m=s.target_distance_m,
            set_type=s.set_type,
        )
        for s in completed_sets
    ]

    sess.garmin_sync_status = "pending"
    sess.garmin_sync_error = None
    await db.commit()

    try:
        activity_id = await upload_session_to_garmin(
            db=db,
            user_id=user_id,
            title=sess.name,
            started_at=sess.started_at,
            finished_at=sess.finished_at,
            sets=fit_inputs,
            sport_type=sess.sport_type,
            override_total_distance_m=override_total_distance_m,
            override_total_duration_sec=override_total_duration_sec,
        )
        sess.garmin_sync_status = "synced"
        sess.garmin_activity_id = activity_id
        sess.garmin_sync_error = None
    except (GarminNotConnectedError, Exception) as exc:
        sess.garmin_sync_status = "failed"
        sess.garmin_sync_error = str(exc)

    await db.commit()


@router.post("/api/sessions/start", status_code=status.HTTP_201_CREATED)
async def start_session(
    body: StartSessionIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    name = body.name
    sport_type = body.sport_type or "strength_training"
    blocks: list[dict[str, Any]] = body.blocks or []
    template_id: int | None = body.template_id
    garmin_workout_id: int | None = body.garmin_workout_id

    if garmin_workout_id is not None:
        try:
            detail = await fetch_garmin_workout_detail(db, user.id, garmin_workout_id)
        except Exception as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Could not load Garmin workout {garmin_workout_id}: {exc}",
            ) from exc
        name = name or detail.get("name") or "Garmin Workout"
        sport_type = detail.get("sport_type") or sport_type
        blocks = detail.get("blocks") or []
    elif template_id is not None:
        res = await db.execute(
            select(WorkoutTemplate).where(WorkoutTemplate.id == template_id, WorkoutTemplate.user_id == user.id)
        )
        tpl = res.scalar_one_or_none()
        if tpl is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Workout template not found")
        name = name or tpl.name
        sport_type = tpl.sport_type or sport_type
        blocks = tpl.blocks_json or []

    name = (name or "Strength Workout").strip()
    expanded_sets = await expand_blocks_to_sets(db, user.id, blocks, sport_type=sport_type)

    # Clean up any older empty in-progress sessions (0 completed sets) so abandoned drafts don't stack up
    old_in_progress = (
        await db.execute(
            select(WorkoutSession)
            .options(selectinload(WorkoutSession.sets))
            .where(WorkoutSession.user_id == user.id, WorkoutSession.status == "in_progress")
        )
    ).scalars().all()
    for old in old_in_progress:
        if not any(s.completed for s in old.sets):
            await db.delete(old)

    sess = WorkoutSession(
        user_id=user.id,
        template_id=template_id,
        garmin_workout_id=garmin_workout_id,
        scheduled_date=body.scheduled_date,
        sport_type=sport_type,
        name=name,
        started_at=utcnow(),
        status="in_progress",
        garmin_sync_status="not_synced",
    )
    for row in expanded_sets:
        sess.sets.append(SessionSet(**row))

    db.add(sess)
    await db.commit()
    sess = await _load_user_session(db, user.id, sess.id)
    return _serialize_session(sess, include_sets=True)


@router.get("/api/sessions")
async def list_sessions(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> list[dict[str, Any]]:
    res = await db.execute(
        select(WorkoutSession)
        .options(selectinload(WorkoutSession.sets))
        .where(WorkoutSession.user_id == user.id)
        .order_by(desc(WorkoutSession.started_at))
        .limit(50)
    )
    return [_serialize_session(s, include_sets=False) for s in res.scalars().all()]


@router.get("/api/sessions/{session_id}")
async def get_session(
    session_id: int,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    sess = await _load_user_session(db, user.id, session_id)
    return _serialize_session(sess, include_sets=True)


@router.put("/api/sessions/{session_id}/sets")
async def sync_session_sets(
    session_id: int,
    body: SyncSetsIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    sess = await _load_user_session(db, user.id, session_id)
    if body.name is not None and body.name.strip():
        sess.name = body.name.strip()
    if body.notes is not None:
        sess.notes = body.notes
    _replace_session_sets(sess, body.sets)
    await db.commit()
    sess = await _load_user_session(db, user.id, session_id)
    return _serialize_session(sess, include_sets=True)


@router.post("/api/sessions/{session_id}/finish")
async def finish_session(
    session_id: int,
    body: FinishSessionIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    sess = await _load_user_session(db, user.id, session_id)
    if body.name is not None and body.name.strip():
        sess.name = body.name.strip()
    if body.notes is not None:
        sess.notes = body.notes
    if body.sport_type is not None and body.sport_type.strip():
        sess.sport_type = body.sport_type.strip()
    if body.sets is not None:
        _replace_session_sets(sess, body.sets)

    sess.status = "completed"
    sess.finished_at = utcnow()
    await db.commit()

    sess = await _load_user_session(db, user.id, session_id)
    if body.sync_to_garmin:
        override_dist_m = body.total_distance_km * 1000.0 if body.total_distance_km is not None else None
        await _sync_session_to_garmin(
            db,
            user.id,
            sess,
            override_total_distance_m=override_dist_m,
            override_total_duration_sec=body.total_duration_sec,
        )
        sess = await _load_user_session(db, user.id, session_id)

    return _serialize_session(sess, include_sets=True)


@router.post("/api/sessions/{session_id}/retry-sync")
async def retry_sync_session(
    session_id: int,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    sess = await _load_user_session(db, user.id, session_id)
    if sess.status != "completed":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Finish the workout before syncing to Garmin Connect",
        )
    await _sync_session_to_garmin(db, user.id, sess)
    sess = await _load_user_session(db, user.id, session_id)
    return _serialize_session(sess, include_sets=True)


@router.delete("/api/sessions/{session_id}")
async def delete_session(
    session_id: int,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, bool]:
    sess = await _load_user_session(db, user.id, session_id)
    await db.delete(sess)
    await db.commit()
    return {"ok": True}


def _serialize_progression_rule(r: ProgressionRule) -> dict[str, Any]:
    is_global = r.garmin_category == "" and r.garmin_exercise_name == ""
    tiers = (
        normalize_weight_tiers(r.weight_tiers_json)
        if (is_global or r.weight_tiers_json)
        else None
    )
    return {
        "id": r.id,
        "garmin_category": r.garmin_category,
        "garmin_exercise_name": r.garmin_exercise_name,
        "display_name": (
            "Default Weight Brackets"
            if is_global
            else format_exercise_label(r.garmin_category, r.garmin_exercise_name)
        ),
        "increment_kg": r.increment_kg,
        "weight_tiers": tiers,
        "rep_increment_bodyweight": r.rep_increment_bodyweight,
        "update_garmin_template": r.update_garmin_template,
    }


@router.get("/api/progression/rules")
async def get_progression_rules(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> list[dict[str, Any]]:
    res = await db.execute(select(ProgressionRule).where(ProgressionRule.user_id == user.id))
    rules = list(res.scalars().all())
    # Ensure a global default rule always exists
    if not any(r.garmin_category == "" and r.garmin_exercise_name == "" for r in rules):
        default_rule = ProgressionRule(
            user_id=user.id,
            garmin_category="",
            garmin_exercise_name="",
            increment_kg=2.5,
            weight_tiers_json=[dict(t) for t in DEFAULT_WEIGHT_TIERS],
            rep_increment_bodyweight=1,
            update_garmin_template=False,
        )
        db.add(default_rule)
        await db.commit()
        await db.refresh(default_rule)
        rules.insert(0, default_rule)

    return [_serialize_progression_rule(r) for r in rules]


@router.put("/api/progression/rules")
async def upsert_progression_rule(
    body: ProgressionRuleIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    cat = body.garmin_category.strip().upper()
    ex = body.garmin_exercise_name.strip().upper()
    is_global = cat == "" and ex == ""

    normalized_tiers = (
        normalize_weight_tiers([t.model_dump() for t in body.weight_tiers])
        if body.weight_tiers is not None
        else None
    )

    res = await db.execute(
        select(ProgressionRule).where(
            ProgressionRule.user_id == user.id,
            ProgressionRule.garmin_category == cat,
            ProgressionRule.garmin_exercise_name == ex,
        )
    )
    rule = res.scalar_one_or_none()
    if rule is None:
        rule = ProgressionRule(
            user_id=user.id,
            garmin_category=cat,
            garmin_exercise_name=ex,
            increment_kg=body.increment_kg,
            weight_tiers_json=normalized_tiers if normalized_tiers is not None else ([dict(t) for t in DEFAULT_WEIGHT_TIERS] if is_global else None),
            rep_increment_bodyweight=body.rep_increment_bodyweight,
            update_garmin_template=body.update_garmin_template,
        )
        db.add(rule)
    else:
        rule.increment_kg = body.increment_kg
        if normalized_tiers is not None:
            rule.weight_tiers_json = normalized_tiers
        rule.rep_increment_bodyweight = body.rep_increment_bodyweight
        rule.update_garmin_template = body.update_garmin_template

    await db.commit()
    await db.refresh(rule)
    return _serialize_progression_rule(rule)


@router.delete("/api/progression/rules/{rule_id}")
async def delete_progression_rule(
    rule_id: int,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, bool]:
    res = await db.execute(
        select(ProgressionRule).where(ProgressionRule.id == rule_id, ProgressionRule.user_id == user.id)
    )
    rule = res.scalar_one_or_none()
    if rule is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Progression rule not found")
    if rule.garmin_category == "" and rule.garmin_exercise_name == "":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Cannot delete the global default progression rule",
        )
    await db.delete(rule)
    await db.commit()
    return {"ok": True}
