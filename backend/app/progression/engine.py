"""Progressive overload calculation and workout block -> session set expansion."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import ProgressionRule, SessionSet, WorkoutSession

DEFAULT_WEIGHT_TIERS: list[dict[str, float | None]] = [
    {"max_weight_kg": 10.0, "increment_kg": 1.0},
    {"max_weight_kg": 30.0, "increment_kg": 2.0},
    {"max_weight_kg": 100.0, "increment_kg": 2.5},
    {"max_weight_kg": None, "increment_kg": 5.0},
]


@dataclass(frozen=True)
class ProgressionSuggestion:
    weight_kg: float | None
    reps: int | None
    note: str | None


def normalize_weight_tiers(raw_tiers: list[dict[str, Any]] | None) -> list[dict[str, float | None]]:
    """Sort finite weight brackets ascending and keep one catch-all (max_weight_kg=None) at the end."""
    if not raw_tiers:
        return [dict(t) for t in DEFAULT_WEIGHT_TIERS]

    finite: list[dict[str, float | None]] = []
    catch_all: dict[str, float | None] | None = None

    for t in raw_tiers:
        inc = max(0.25, float(t.get("increment_kg") or 2.5))
        raw_max = t.get("max_weight_kg")
        if raw_max is None or raw_max == "":
            catch_all = {"max_weight_kg": None, "increment_kg": inc}
        else:
            max_w = float(raw_max)
            if max_w > 0:
                finite.append({"max_weight_kg": max_w, "increment_kg": inc})

    finite.sort(key=lambda item: float(item["max_weight_kg"] or 0.0))
    if catch_all is None:
        fallback_inc = finite[-1]["increment_kg"] if finite else 2.5
        catch_all = {"max_weight_kg": None, "increment_kg": fallback_inc}

    return [*finite, catch_all]


def resolve_increment_from_tiers(current_weight_kg: float, tiers: list[dict[str, Any]] | None) -> float:
    """Return the increment_kg for a given current weight using ordered weight brackets."""
    normalized = normalize_weight_tiers(tiers)
    for tier in normalized:
        max_w = tier.get("max_weight_kg")
        if max_w is None or current_weight_kg <= float(max_w):
            return float(tier["increment_kg"] or 2.5)
    return float(normalized[-1]["increment_kg"] or 2.5)


async def _get_rules_for_exercise(
    db: AsyncSession,
    user_id: int,
    category: str,
    exercise_name: str,
) -> tuple[ProgressionRule | None, ProgressionRule | None]:
    """Return (override_rule, global_default_rule)."""
    res = await db.execute(
        select(ProgressionRule).where(
            ProgressionRule.user_id == user_id,
            ProgressionRule.garmin_category.in_([category, ""]),
            ProgressionRule.garmin_exercise_name.in_([exercise_name, ""]),
        )
    )
    rules = list(res.scalars().all())
    exact = next(
        (r for r in rules if r.garmin_category == category and r.garmin_exercise_name == exercise_name and category != ""),
        None,
    )
    cat_only = next(
        (r for r in rules if r.garmin_category == category and r.garmin_exercise_name == "" and category != ""),
        None,
    )
    global_rule = next((r for r in rules if r.garmin_category == "" and r.garmin_exercise_name == ""), None)
    return (exact or cat_only), global_rule


async def suggest_exercise_targets(
    db: AsyncSession,
    user_id: int,
    category: str,
    exercise_name: str,
    template_weight_kg: float | None,
    template_reps: int | None,
) -> ProgressionSuggestion:
    """Compute progressive overload target weight & reps from the user's last completed session."""
    override_rule, global_rule = await _get_rules_for_exercise(db, user_id, category, exercise_name)
    rep_inc_bw = (
        override_rule.rep_increment_bodyweight
        if override_rule is not None
        else (global_rule.rep_increment_bodyweight if global_rule is not None else 1)
    )

    # Find the most recent completed session containing this working exercise
    stmt = (
        select(SessionSet)
        .join(WorkoutSession, SessionSet.session_id == WorkoutSession.id)
        .where(
            WorkoutSession.user_id == user_id,
            WorkoutSession.status == "completed",
            SessionSet.completed.is_(True),
            SessionSet.set_type == "working",
            SessionSet.garmin_category == category,
            SessionSet.garmin_exercise_name == exercise_name,
        )
        .order_by(desc(WorkoutSession.finished_at), SessionSet.order_index)
        .limit(20)
    )
    res = await db.execute(stmt)
    recent_sets = list(res.scalars().all())

    if not recent_sets:
        return ProgressionSuggestion(
            weight_kg=template_weight_kg,
            reps=template_reps,
            note="From workout template" if (template_weight_kg or template_reps) else None,
        )

    last_session_id = recent_sets[0].session_id
    last_sets = [s for s in recent_sets if s.session_id == last_session_id]

    weights = [s.actual_weight_kg or 0.0 for s in last_sets]
    last_max_weight = max(weights) if weights else 0.0

    # When Garmin history imports warmups as active sets (e.g. 40kg x 30 before 80kg x 7/7/7),
    # judge progression only on sets near the top working weight (>= 75% of max weight).
    if last_max_weight > 0:
        working_sets = [s for s in last_sets if (s.actual_weight_kg or 0.0) >= last_max_weight * 0.75]
        reps_list = [s.actual_reps or 0 for s in working_sets]
    else:
        reps_list = [s.actual_reps or 0 for s in last_sets]

    # Target reps to judge progression: template reps, or last target reps, or 8
    goal_reps = template_reps or (last_sets[0].target_reps if last_sets[0].target_reps else 8)
    hit_all_targets = all(r >= goal_reps for r in reps_list) and len(reps_list) > 0

    reps_summary = "/".join(str(r) for r in reps_list)

    if last_max_weight > 0:
        if override_rule is not None:
            increment_kg = (
                resolve_increment_from_tiers(last_max_weight, override_rule.weight_tiers_json)
                if override_rule.weight_tiers_json
                else float(override_rule.increment_kg)
            )
        elif global_rule is not None and global_rule.weight_tiers_json:
            increment_kg = resolve_increment_from_tiers(last_max_weight, global_rule.weight_tiers_json)
        elif global_rule is not None:
            increment_kg = resolve_increment_from_tiers(last_max_weight, DEFAULT_WEIGHT_TIERS)
        else:
            increment_kg = resolve_increment_from_tiers(last_max_weight, DEFAULT_WEIGHT_TIERS)

        if hit_all_targets:
            next_weight = round(last_max_weight + increment_kg, 2)
            return ProgressionSuggestion(
                weight_kg=next_weight,
                reps=goal_reps,
                note=f"+{increment_kg:g} kg (last: {reps_summary} @ {last_max_weight:g} kg)",
            )
        return ProgressionSuggestion(
            weight_kg=last_max_weight,
            reps=goal_reps,
            note=f"Keep {last_max_weight:g} kg (last: {reps_summary})",
        )

    # Bodyweight exercise (weight == 0)
    if hit_all_targets:
        next_reps = goal_reps + rep_inc_bw
        return ProgressionSuggestion(
            weight_kg=0.0,
            reps=next_reps,
            note=f"+{rep_inc_bw} rep bodyweight (last: {reps_summary})",
        )
    return ProgressionSuggestion(
        weight_kg=0.0,
        reps=goal_reps,
        note=f"Keep {goal_reps} reps bodyweight (last: {reps_summary})",
    )


async def expand_blocks_to_sets(
    db: AsyncSession,
    user_id: int,
    blocks: list[dict[str, Any]],
    sport_type: str = "strength_training",
) -> list[dict[str, Any]]:
    """Expand structured blocks (including supersets/intervals) into ordered set/step rows."""
    is_strength = sport_type == "strength_training"
    suggestion_cache: dict[tuple[str, str], ProgressionSuggestion] = {}
    rows: list[dict[str, Any]] = []
    order_index = 0

    for block_index, block in enumerate(blocks):
        rounds = max(1, int(block.get("rounds") or 1))
        block_label = block.get("label")
        exercises = block.get("exercises") or []

        for round_index in range(rounds):
            for ex in exercises:
                set_type = ex.get("set_type") or "working"
                cat = (ex.get("garmin_category") or ("UNKNOWN" if is_strength else "CARDIO")).strip().upper()
                ex_name = (ex.get("garmin_exercise_name") or "").strip().upper()
                display_name = ex.get("display_name") or ex_name or cat
                target_type = ex.get("target_type") or ("reps" if is_strength else "time")
                target_duration_sec = ex.get("target_duration_sec")
                target_distance_m = ex.get("target_distance_m")
                target_summary = ex.get("target_summary")
                tpl_weight = ex.get("target_weight_kg")
                tpl_reps = ex.get("target_reps")
                rest_sec = int(ex.get("rest_sec") if ex.get("rest_sec") is not None else (90 if is_strength else 0))

                if is_strength and target_type == "reps":
                    if set_type == "working":
                        cache_key = (cat, ex_name)
                        if cache_key not in suggestion_cache:
                            suggestion_cache[cache_key] = await suggest_exercise_targets(
                                db, user_id, cat, ex_name, tpl_weight, tpl_reps
                            )
                        sug = suggestion_cache[cache_key]
                        target_weight = sug.weight_kg
                        target_reps = sug.reps
                        note = sug.note
                    else:
                        target_weight = tpl_weight
                        target_reps = tpl_reps
                        note = "Warmup"
                else:
                    # Cardio / running / rowing / timed step — no weight/reps progression
                    target_weight = None
                    target_reps = None
                    note = target_summary

                rows.append(
                    {
                        "block_index": block_index,
                        "block_label": block_label,
                        "round_index": round_index,
                        "total_rounds": rounds,
                        "order_index": order_index,
                        "set_type": set_type,
                        "garmin_category": cat,
                        "garmin_exercise_name": ex_name,
                        "display_name": display_name,
                        "target_type": target_type,
                        "target_duration_sec": target_duration_sec,
                        "target_distance_m": target_distance_m,
                        "target_summary": target_summary,
                        "target_reps": target_reps,
                        "actual_reps": target_reps,
                        "target_weight_kg": target_weight,
                        "actual_weight_kg": target_weight,
                        "progression_note": note,
                        "duration_sec": int(target_duration_sec) if target_duration_sec else 40,
                        "rest_sec": rest_sec,
                        "completed": False,
                    }
                )
                order_index += 1

    return rows
