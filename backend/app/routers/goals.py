"""Personal PR Goals CRUD & live progress evaluation (Lifting PRs + Garmin Running PRs)."""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import asc, desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import get_current_user
from app.db.models import PersonalGoal, SessionSet, User, WorkoutSession
from app.db.session import get_db
from app.garmin.client import fetch_garmin_personal_records

router = APIRouter(prefix="/api/goals", tags=["goals"])

RUNNING_PR_TYPES: dict[int, str] = {
    1: "1K Run",
    2: "1 Mile Run",
    3: "5K Run",
    4: "10K Run",
    5: "Half Marathon",
    6: "Marathon",
}

# Garmin Connect official all-time strength PR typeIds (stored in grams)
STRENGTH_GARMIN_PR_MAP: dict[tuple[str, str], int] = {
    ("SQUAT", ""): 30,
    ("SQUAT", "BARBELL_BACK_SQUAT"): 30,
    ("SQUAT", "BARBELL_SQUAT"): 30,
    ("DEADLIFT", ""): 31,
    ("DEADLIFT", "BARBELL_DEADLIFT"): 31,
    ("BENCH_PRESS", ""): 32,
    ("BENCH_PRESS", "BARBELL_BENCH_PRESS"): 32,
}


class GoalIn(BaseModel):
    goal_type: Literal["lifting_pr", "running_pr"]
    title: str | None = Field(default=None, max_length=160)
    garmin_category: str | None = Field(default=None, max_length=80)
    garmin_exercise_name: str | None = Field(default="", max_length=120)
    target_weight_kg: float | None = Field(default=None, ge=0, le=1000)
    target_reps: int | None = Field(default=1, ge=1, le=500)
    garmin_pr_type_id: int | None = None
    target_time_sec: int | None = Field(default=None, ge=30, le=86400)


class GoalUpdateIn(BaseModel):
    title: str | None = Field(default=None, max_length=160)
    target_weight_kg: float | None = Field(default=None, ge=0, le=1000)
    target_reps: int | None = Field(default=None, ge=1, le=500)
    target_time_sec: int | None = Field(default=None, ge=30, le=86400)


class GoalReorderIn(BaseModel):
    goal_ids: list[int] = Field(min_length=1)


def _validate_goal_fields(
    body: GoalIn,
) -> tuple[str, str | None, str | None, float | None, int | None, int | None, int | None]:
    if body.goal_type == "lifting_pr":
        cat = (body.garmin_category or "").strip().upper()
        ex_name = (body.garmin_exercise_name or "").strip().upper()
        if not cat:
            raise HTTPException(status_code=400, detail="Please choose an exercise for a lifting PR goal")
        weight_kg = round(float(body.target_weight_kg or 0.0), 2)
        reps = int(body.target_reps or 1)
        if weight_kg <= 0 and reps < 1:
            raise HTTPException(status_code=400, detail="Enter a target weight (kg) or target reps")
        title = (body.title or "").strip() or (ex_name or cat).replace("_", " ").title()
        return title, cat, ex_name, weight_kg, reps, None, None

    # running_pr
    pr_type_id = body.garmin_pr_type_id
    if pr_type_id not in RUNNING_PR_TYPES:
        raise HTTPException(status_code=400, detail="Invalid running distance PR type")
    if not body.target_time_sec or body.target_time_sec <= 0:
        raise HTTPException(status_code=400, detail="Target time must be greater than 0")
    title = (body.title or "").strip() or RUNNING_PR_TYPES[pr_type_id]
    return title, None, None, None, None, pr_type_id, int(body.target_time_sec)


async def evaluate_user_goals(
    db: AsyncSession,
    user_id: int,
    garmin_prs: dict[int, dict[str, Any]],
) -> list[dict[str, Any]]:
    """Fetch all personal goals for a user and compute live current bests & progress percentages."""
    res = await db.execute(
        select(PersonalGoal)
        .where(PersonalGoal.user_id == user_id)
        .order_by(asc(PersonalGoal.sort_order), asc(PersonalGoal.created_at), asc(PersonalGoal.id))
    )
    goals = list(res.scalars().all())
    if not goals:
        return []

    # Pre-load local completed strength sets only if the user has at least one lifting_pr goal
    completed_sets: list[tuple[str, str, float, int | None, str | None]] = []

    if any(g.goal_type == "lifting_pr" for g in goals):
        sets_res = await db.execute(
            select(
                SessionSet.garmin_category,
                SessionSet.garmin_exercise_name,
                SessionSet.actual_weight_kg,
                SessionSet.actual_reps,
                WorkoutSession.started_at,
            )
            .join(WorkoutSession, SessionSet.session_id == WorkoutSession.id)
            .where(
                WorkoutSession.user_id == user_id,
                WorkoutSession.status == "completed",
                SessionSet.completed.is_(True),
            )
            .order_by(desc(WorkoutSession.started_at))
        )
        for cat_raw, ex_raw, weight, reps, started_at in sets_res.all():
            cat = (cat_raw or "").upper()
            ex = (ex_raw or "").upper()
            w = round(float(weight), 2) if weight is not None else 0.0
            r = int(reps) if reps is not None else None
            dt_str = started_at.date().isoformat() if started_at else None
            completed_sets.append((cat, ex, w, r, dt_str))

    out: list[dict[str, Any]] = []
    for g in goals:
        if g.goal_type == "lifting_pr":
            cat = (g.garmin_category or "").upper()
            ex = (g.garmin_exercise_name or "").upper()
            target_kg = round(float(g.target_weight_kg or 0), 2)
            target_reps = max(1, int(g.target_reps or 1))

            best_kg: float | None = None
            best_reps: int | None = None
            pr_date: str | None = None
            source: str | None = None

            matching_sets = [
                (w, r, dt_str)
                for c, e, w, r, dt_str in completed_sets
                if c == cat and (not ex or e == ex)
            ]

            if target_kg > 0:
                # Heaviest set with at least target_reps (for 1RM goals, sets with reps>=1 or None qualify)
                qualifying = [
                    (w, r, dt_str)
                    for w, r, dt_str in matching_sets
                    if w > 0 and ((r is not None and r >= target_reps) or (target_reps == 1 and r is None))
                ]
                if qualifying:
                    qualifying.sort(key=lambda x: (x[0], x[1] or 0, x[2] or ""), reverse=True)
                    best_kg, best_reps, pr_date = qualifying[0]
                    source = "okter"

                # For 1RM goals, also check Garmin Connect's official Squat/Deadlift/Bench all-time PR
                if target_reps == 1:
                    garmin_pr_id = STRENGTH_GARMIN_PR_MAP.get((cat, ex))
                    if garmin_pr_id is not None and garmin_pr_id in garmin_prs:
                        raw_pr = garmin_prs[garmin_pr_id]
                        garmin_kg = round(float(raw_pr["value"]) / 1000.0, 2)
                        if garmin_kg > 0 and (best_kg is None or garmin_kg > best_kg):
                            best_kg = garmin_kg
                            best_reps = 1
                            pr_date = (raw_pr.get("date") or "")[:10] or None
                            source = "garmin_pr"

                progress_pct = 0.0
                achieved = False
                if best_kg is not None:
                    progress_pct = round(min(100.0, (best_kg / target_kg) * 100.0), 1)
                    achieved = best_kg >= target_kg
            else:
                # Bodyweight / rep-only goal (target_weight_kg == 0)
                qualifying_reps = [(r, w, dt_str) for w, r, dt_str in matching_sets if r is not None and r > 0]
                if qualifying_reps:
                    qualifying_reps.sort(key=lambda x: (x[0], x[1], x[2] or ""), reverse=True)
                    best_reps, best_kg, pr_date = qualifying_reps[0]
                    source = "okter"

                progress_pct = 0.0
                achieved = False
                if best_reps is not None:
                    progress_pct = round(min(100.0, (best_reps / target_reps) * 100.0), 1)
                    achieved = best_reps >= target_reps

            out.append(
                {
                    "id": g.id,
                    "goal_type": g.goal_type,
                    "title": g.title,
                    "garmin_category": g.garmin_category,
                    "garmin_exercise_name": g.garmin_exercise_name,
                    "target_weight_kg": target_kg,
                    "target_reps": target_reps,
                    "current_best_kg": best_kg,
                    "current_best_reps": best_reps,
                    "garmin_pr_type_id": None,
                    "target_time_sec": None,
                    "current_best_sec": None,
                    "progress_pct": progress_pct,
                    "achieved": achieved,
                    "pr_date": pr_date,
                    "source": source,
                }
            )
        else:
            # running_pr
            pr_type_id = g.garmin_pr_type_id
            target_sec = int(g.target_time_sec or 0)
            best_sec: int | None = None
            pr_date = None
            source = None

            if pr_type_id is not None and pr_type_id in garmin_prs:
                raw_pr = garmin_prs[pr_type_id]
                val = float(raw_pr["value"])
                if val > 0:
                    best_sec = int(round(val))
                    pr_date = (raw_pr.get("date") or "")[:10] or None
                    source = "garmin_pr"

            progress_pct = 0.0
            achieved = False
            if best_sec is not None and best_sec > 0 and target_sec > 0:
                achieved = best_sec <= target_sec
                progress_pct = 100.0 if achieved else round(min(99.9, (target_sec / best_sec) * 100.0), 1)

            out.append(
                {
                    "id": g.id,
                    "goal_type": g.goal_type,
                    "title": g.title,
                    "garmin_category": None,
                    "garmin_exercise_name": None,
                    "target_weight_kg": None,
                    "target_reps": None,
                    "current_best_kg": None,
                    "current_best_reps": None,
                    "garmin_pr_type_id": pr_type_id,
                    "target_time_sec": target_sec,
                    "current_best_sec": best_sec,
                    "progress_pct": progress_pct,
                    "achieved": achieved,
                    "pr_date": pr_date,
                    "source": source,
                }
            )

    return out


def format_garmin_running_prs(garmin_prs: dict[int, dict[str, Any]]) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    for type_id, label in RUNNING_PR_TYPES.items():
        pr = garmin_prs.get(type_id)
        items.append(
            {
                "type_id": type_id,
                "label": label,
                "best_time_sec": int(round(float(pr["value"]))) if pr and pr.get("value") else None,
                "date": ((pr.get("date") or "")[:10] or None) if pr else None,
            }
        )
    return items


@router.get("")
async def list_goals(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    garmin_prs = await fetch_garmin_personal_records(db, user.id, force_refresh=False)
    goals = await evaluate_user_goals(db, user.id, garmin_prs)
    return {
        "goals": goals,
        "garmin_running_prs": format_garmin_running_prs(garmin_prs),
    }


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_goal(
    body: GoalIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    title, cat, ex_name, target_kg, target_reps, pr_type_id, target_sec = _validate_goal_fields(body)
    max_order_res = await db.execute(
        select(func.coalesce(func.max(PersonalGoal.sort_order), -1)).where(PersonalGoal.user_id == user.id)
    )
    next_order = int(max_order_res.scalar_one()) + 1
    goal = PersonalGoal(
        user_id=user.id,
        goal_type=body.goal_type,
        title=title,
        garmin_category=cat,
        garmin_exercise_name=ex_name,
        target_weight_kg=target_kg,
        target_reps=target_reps,
        garmin_pr_type_id=pr_type_id,
        target_time_sec=target_sec,
        sort_order=next_order,
    )
    db.add(goal)
    await db.commit()
    await db.refresh(goal)

    garmin_prs = await fetch_garmin_personal_records(db, user.id, force_refresh=False)
    all_goals = await evaluate_user_goals(db, user.id, garmin_prs)
    created = next((g for g in all_goals if g["id"] == goal.id), None)
    return created or {"id": goal.id}


@router.put("/reorder")
async def reorder_goals(
    body: GoalReorderIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, bool]:
    res = await db.execute(select(PersonalGoal).where(PersonalGoal.user_id == user.id))
    user_goals = {g.id: g for g in res.scalars().all()}
    order_pos = 0
    seen: set[int] = set()
    for gid in body.goal_ids:
        if gid in user_goals and gid not in seen:
            user_goals[gid].sort_order = order_pos
            seen.add(gid)
            order_pos += 1
    # Keep any goals omitted from the payload stably after the ordered ones
    for gid, g in sorted(user_goals.items(), key=lambda kv: (kv[1].sort_order, kv[0])):
        if gid not in seen:
            g.sort_order = order_pos
            order_pos += 1
    await db.commit()
    return {"ok": True}


@router.put("/{goal_id}")
async def update_goal(
    goal_id: int,
    body: GoalUpdateIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    res = await db.execute(
        select(PersonalGoal).where(PersonalGoal.id == goal_id, PersonalGoal.user_id == user.id)
    )
    goal = res.scalar_one_or_none()
    if goal is None:
        raise HTTPException(status_code=404, detail="Goal not found")

    if body.title is not None and body.title.strip():
        goal.title = body.title.strip()
    if goal.goal_type == "lifting_pr":
        if body.target_weight_kg is not None:
            goal.target_weight_kg = round(float(body.target_weight_kg), 2)
        if body.target_reps is not None:
            goal.target_reps = int(body.target_reps)
    if goal.goal_type == "running_pr" and body.target_time_sec is not None:
        goal.target_time_sec = int(body.target_time_sec)

    await db.commit()
    garmin_prs = await fetch_garmin_personal_records(db, user.id, force_refresh=False)
    all_goals = await evaluate_user_goals(db, user.id, garmin_prs)
    updated = next((g for g in all_goals if g["id"] == goal.id), None)
    return updated or {"id": goal.id}


@router.delete("/{goal_id}")
async def delete_goal(
    goal_id: int,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, bool]:
    res = await db.execute(
        select(PersonalGoal).where(PersonalGoal.id == goal_id, PersonalGoal.user_id == user.id)
    )
    goal = res.scalar_one_or_none()
    if goal is None:
        raise HTTPException(status_code=404, detail="Goal not found")
    await db.delete(goal)
    await db.commit()
    return {"ok": True}
