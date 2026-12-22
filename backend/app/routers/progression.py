"""Progression charts & Garmin strength history import endpoints."""

from __future__ import annotations

from collections import defaultdict
from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import asc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import get_current_user
from app.db.models import SessionSet, User, WorkoutSession
from app.db.session import get_db
from app.garmin.client import GarminNotConnectedError, fetch_garmin_strength_history
from app.garmin.exercises import format_exercise_label

router = APIRouter(prefix="/api/progression", tags=["progression"])


def _ensure_utc(dt: datetime) -> datetime:
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)


def _parse_garmin_dt(raw: str | None) -> datetime:
    if not raw:
        return datetime.now(timezone.utc)
    cleaned = raw.strip().replace(" ", "T")
    try:
        dt = datetime.fromisoformat(cleaned)
        return _ensure_utc(dt)
    except ValueError:
        return datetime.now(timezone.utc)


def _estimate_1rm(weight_kg: float, reps: int) -> float:
    if weight_kg <= 0 or reps <= 0:
        return 0.0
    if reps == 1:
        return round(weight_kg, 1)
    # Epley formula (capped at reasonable rep range for working sets)
    capped_reps = min(reps, 15)
    return round(weight_kg * (1.0 + capped_reps / 30.0), 1)


def _summarize_session_sets(sets: list[SessionSet]) -> dict[str, Any]:
    """Summarize one session's sets for a single exercise (filtering warmup outliers cleanly)."""
    weights = [float(s.actual_weight_kg or 0.0) for s in sets]
    reps_list = [int(s.actual_reps or 0) for s in sets]
    max_weight = max(weights) if weights else 0.0

    # Reps achieved at the heaviest weight in this session (best set at top weight)
    if max_weight > 0:
        top_weight_sets = [s for s in sets if float(s.actual_weight_kg or 0.0) == max_weight]
        reps_at_max_weight = max(int(s.actual_reps or 0) for s in top_weight_sets)
    else:
        reps_at_max_weight = max(reps_list) if reps_list else 0

    max_reps = max(reps_list) if reps_list else 0
    total_reps = sum(reps_list)
    total_volume = round(
        sum(float(s.actual_weight_kg or 0.0) * int(s.actual_reps or 0) for s in sets), 1
    )
    best_e1rm = max(
        (_estimate_1rm(float(s.actual_weight_kg or 0.0), int(s.actual_reps or 0)) for s in sets),
        default=0.0,
    )
    return {
        "max_weight_kg": round(max_weight, 2),
        "reps_at_max_weight": reps_at_max_weight,
        "max_reps": max_reps,
        "total_reps": total_reps,
        "total_sets": len(sets),
        "total_volume_kg": total_volume,
        "estimated_1rm_kg": best_e1rm,
        "sets": [
            {
                "weight_kg": round(float(s.actual_weight_kg or 0.0), 2),
                "reps": int(s.actual_reps or 0),
                "set_type": s.set_type,
            }
            for s in sets
        ],
    }


@router.post("/import-garmin")
async def import_garmin_strength_history(
    limit: int = Query(default=40, ge=1, le=100),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    existing_res = await db.execute(
        select(WorkoutSession.garmin_activity_id).where(
            WorkoutSession.user_id == user.id,
            WorkoutSession.garmin_activity_id.is_not(None),
        )
    )
    existing_ids = {int(row[0]) for row in existing_res.all() if row[0] is not None}

    try:
        fetched = await fetch_garmin_strength_history(
            db, user.id, existing_activity_ids=existing_ids, limit=limit
        )
    except GarminNotConnectedError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Failed to import Garmin strength history: {exc}",
        ) from exc

    imported_count = 0
    for item in fetched:
        started_at = _parse_garmin_dt(item.get("start_time_gmt") or item.get("start_time_local"))
        dur_sec = max(60, int(item.get("duration_sec") or 0))
        finished_at = started_at + timedelta(seconds=dur_sec)

        sess = WorkoutSession(
            user_id=user.id,
            name=item["name"],
            started_at=started_at,
            finished_at=finished_at,
            status="completed",
            garmin_sync_status="imported",
            garmin_activity_id=item["activity_id"],
        )

        for idx, s in enumerate(item["sets"]):
            cat = s["garmin_category"]
            ex_name = s["garmin_exercise_name"]
            display = format_exercise_label(cat, ex_name)
            sess.sets.append(
                SessionSet(
                    block_index=0,
                    block_label=display,
                    round_index=idx,
                    total_rounds=1,
                    order_index=idx,
                    set_type="working",
                    garmin_category=cat,
                    garmin_exercise_name=ex_name,
                    display_name=display,
                    target_reps=s["reps"],
                    actual_reps=s["reps"],
                    target_weight_kg=s["weight_kg"],
                    actual_weight_kg=s["weight_kg"],
                    duration_sec=s["duration_sec"],
                    rest_sec=60,
                    completed=True,
                    completed_at=finished_at,
                )
            )

        db.add(sess)
        imported_count += 1

    await db.commit()
    return {"imported_sessions": imported_count, "already_imported": len(existing_ids)}


@router.get("/exercises")
async def list_progressed_exercises(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> list[dict[str, Any]]:
    stmt = (
        select(SessionSet, WorkoutSession)
        .join(WorkoutSession, SessionSet.session_id == WorkoutSession.id)
        .where(
            WorkoutSession.user_id == user.id,
            WorkoutSession.status == "completed",
            SessionSet.completed.is_(True),
            SessionSet.set_type == "working",
        )
        .order_by(asc(WorkoutSession.started_at), asc(SessionSet.order_index))
    )
    rows = (await db.execute(stmt)).all()

    # Group by (category, exercise_name) -> ordered sessions
    by_exercise: dict[tuple[str, str], dict[int, tuple[WorkoutSession, list[SessionSet]]]] = defaultdict(dict)
    display_names: dict[tuple[str, str], str] = {}

    for s, sess in rows:
        key = (s.garmin_category, s.garmin_exercise_name)
        display_names[key] = s.display_name or format_exercise_label(s.garmin_category, s.garmin_exercise_name)
        if sess.id not in by_exercise[key]:
            by_exercise[key][sess.id] = (sess, [])
        by_exercise[key][sess.id][1].append(s)

    items: list[dict[str, Any]] = []
    for key, sess_map in by_exercise.items():
        ordered = sorted(sess_map.values(), key=lambda pair: _ensure_utc(pair[0].started_at))
        summaries = [(_ensure_utc(sess.started_at), _summarize_session_sets(s_list)) for sess, s_list in ordered]

        first_summary = summaries[0][1]
        latest_dt, latest_summary = summaries[-1]

        best_weight = max(s["max_weight_kg"] for _, s in summaries)
        best_reps = max(s["max_reps"] for _, s in summaries)
        best_e1rm = max(s["estimated_1rm_kg"] for _, s in summaries)

        weight_delta = round(latest_summary["max_weight_kg"] - first_summary["max_weight_kg"], 2)
        reps_delta = latest_summary["reps_at_max_weight"] - first_summary["reps_at_max_weight"]

        items.append(
            {
                "garmin_category": key[0],
                "garmin_exercise_name": key[1],
                "display_name": display_names[key],
                "sessions_count": len(summaries),
                "latest_date": latest_dt.isoformat(),
                "is_bodyweight": best_weight == 0,
                "first_max_weight_kg": first_summary["max_weight_kg"],
                "latest_max_weight_kg": latest_summary["max_weight_kg"],
                "weight_delta_kg": weight_delta,
                "best_weight_kg": best_weight,
                "first_reps": first_summary["reps_at_max_weight"],
                "latest_reps": latest_summary["reps_at_max_weight"],
                "reps_delta": reps_delta,
                "best_reps": best_reps,
                "best_e1rm_kg": best_e1rm,
            }
        )

    # Sort by most tracked exercises first, then most recently performed
    items.sort(key=lambda x: (-x["sessions_count"], x["latest_date"]), reverse=False)
    items.sort(key=lambda x: (x["sessions_count"], x["latest_date"]), reverse=True)
    return items


@router.get("/exercises/chart")
async def get_exercise_progression_chart(
    category: str = Query(..., min_length=1),
    exercise_name: str = Query(default=""),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    cat_key = category.strip().upper()
    ex_key = exercise_name.strip().upper()

    stmt = (
        select(SessionSet, WorkoutSession)
        .join(WorkoutSession, SessionSet.session_id == WorkoutSession.id)
        .where(
            WorkoutSession.user_id == user.id,
            WorkoutSession.status == "completed",
            SessionSet.completed.is_(True),
            SessionSet.set_type == "working",
            SessionSet.garmin_category == cat_key,
            SessionSet.garmin_exercise_name == ex_key,
        )
        .order_by(asc(WorkoutSession.started_at), asc(SessionSet.order_index))
    )
    rows = (await db.execute(stmt)).all()

    by_session: dict[int, tuple[WorkoutSession, list[SessionSet]]] = {}
    display_name = format_exercise_label(cat_key, ex_key)

    for s, sess in rows:
        if s.display_name:
            display_name = s.display_name
        if sess.id not in by_session:
            by_session[sess.id] = (sess, [])
        by_session[sess.id][1].append(s)

    ordered = sorted(by_session.values(), key=lambda pair: _ensure_utc(pair[0].started_at))
    points: list[dict[str, Any]] = []
    for sess, s_list in ordered:
        summary = _summarize_session_sets(s_list)
        points.append(
            {
                "session_id": sess.id,
                "session_name": sess.name,
                "date": _ensure_utc(sess.started_at).isoformat(),
                **summary,
            }
        )

    best_weight = max((p["max_weight_kg"] for p in points), default=0.0)
    best_reps = max((p["max_reps"] for p in points), default=0)
    best_e1rm = max((p["estimated_1rm_kg"] for p in points), default=0.0)
    weight_delta = round(points[-1]["max_weight_kg"] - points[0]["max_weight_kg"], 2) if len(points) >= 2 else 0.0
    reps_delta = (points[-1]["reps_at_max_weight"] - points[0]["reps_at_max_weight"]) if len(points) >= 2 else 0
    e1rm_delta = round(points[-1]["estimated_1rm_kg"] - points[0]["estimated_1rm_kg"], 1) if len(points) >= 2 else 0.0

    return {
        "garmin_category": cat_key,
        "garmin_exercise_name": ex_key,
        "display_name": display_name,
        "is_bodyweight": best_weight == 0,
        "summary": {
            "sessions_count": len(points),
            "best_weight_kg": best_weight,
            "best_reps": best_reps,
            "best_e1rm_kg": best_e1rm,
            "latest_weight_kg": points[-1]["max_weight_kg"] if points else 0.0,
            "latest_reps": points[-1]["reps_at_max_weight"] if points else 0,
            "weight_delta_kg": weight_delta,
            "reps_delta": reps_delta,
            "e1rm_delta_kg": e1rm_delta,
        },
        "points": points,
    }
