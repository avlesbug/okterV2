"""Parse Garmin Connect structured workout JSON (strength + running/rowing/cardio) into normalized blocks."""

from __future__ import annotations

from typing import Any

from app.garmin.exercises import format_exercise_label

SPORT_INTERVAL_LABEL = {
    "running": "Run",
    "cycling": "Bike",
    "swimming": "Swim",
    "cardio_training": "Cardio",
    "rowing": "Row",
    "walking": "Walk",
    "hiking": "Hike",
}


def _mps_to_pace_str(mps: float) -> str:
    """Convert meters/second to min:sec /km string (e.g. 4.7619 -> '3:30')."""
    if mps <= 0:
        return ""
    sec_per_km = int(round(1000.0 / mps))
    mins, secs = divmod(sec_per_km, 60)
    return f"{mins}:{secs:02d}"


def _avg_target_mps(step: dict[str, Any]) -> float | None:
    target_key = (step.get("targetType") or {}).get("workoutTargetTypeKey") or ""
    if target_key not in ("pace.zone", "speed.zone"):
        return None
    speeds = [
        float(v)
        for v in (step.get("targetValueOne"), step.get("targetValueTwo"))
        if v is not None and float(v) > 0
    ]
    if not speeds:
        return None
    return sum(speeds) / len(speeds)


def _format_target_summary(step: dict[str, Any]) -> str | None:
    target_key = (step.get("targetType") or {}).get("workoutTargetTypeKey") or ""
    v1 = step.get("targetValueOne")
    v2 = step.get("targetValueTwo")
    zone = step.get("zoneNumber")

    if target_key == "pace.zone":
        speeds = [float(v) for v in (v1, v2) if v is not None and float(v) > 0]
        if not speeds:
            return None
        # Higher m/s = faster pace (smaller min:sec/km)
        fast = _mps_to_pace_str(max(speeds))
        slow = _mps_to_pace_str(min(speeds))
        if fast == slow:
            return f"Tempo · {fast} /km"
        return f"Tempo · {fast}–{slow} /km"

    if target_key == "heart.rate.zone":
        if zone:
            return f"HR Zone {zone}"
        vals = [int(round(float(v))) for v in (v1, v2) if v is not None and float(v) > 0]
        if len(vals) == 2:
            return f"HR · {min(vals)}–{max(vals)} bpm"
        if len(vals) == 1:
            return f"HR · {vals[0]} bpm"

    if target_key == "speed.zone":
        speeds = [round(float(v) * 3.6, 1) for v in (v1, v2) if v is not None and float(v) > 0]
        if len(speeds) == 2 and speeds[0] != speeds[1]:
            return f"Speed · {min(speeds):g}–{max(speeds):g} km/h"
        if speeds:
            return f"Speed · {speeds[0]:g} km/h"

    if target_key == "cadence":
        vals = [int(round(float(v))) for v in (v1, v2) if v is not None and float(v) > 0]
        if len(vals) == 2 and vals[0] != vals[1]:
            return f"Cadence · {min(vals)}–{max(vals)} spm"
        if vals:
            return f"Cadence · {vals[0]} spm"

    return None


def _cardio_step_label(
    step_type_key: str,
    sport_key: str,
    category: str,
    exercise_name: str,
    description: str | None,
) -> str:
    if exercise_name or (category and category != "UNKNOWN"):
        base = format_exercise_label(category, exercise_name)
        if step_type_key == "warmup":
            return f"{base} (Warmup)"
        if step_type_key == "cooldown":
            return f"{base} (Cooldown)"
        return base

    if description and description.strip():
        return description.strip()

    if step_type_key == "warmup":
        return "Warmup"
    if step_type_key == "cooldown":
        return "Cooldown"
    if step_type_key == "recovery":
        return "Recovery"
    if step_type_key == "rest":
        return "Rest"

    return SPORT_INTERVAL_LABEL.get(sport_key, "Interval")


def _parse_step_sequence(
    steps: list[dict[str, Any]],
    sport_key: str,
    in_repeat_group: bool = False,
) -> list[dict[str, Any]]:
    """Parse ExecutableStepDTOs into normalized exercise/interval entries."""
    is_strength = sport_key == "strength_training"
    exercises: list[dict[str, Any]] = []

    for step in steps:
        if step.get("type") != "ExecutableStepDTO":
            continue
        step_type_key = (step.get("stepType") or {}).get("stepTypeKey", "")
        end_cond = step.get("endCondition") or {}
        end_cond_key = end_cond.get("conditionTypeKey", "")
        end_val = step.get("endConditionValue")
        description = step.get("description")

        # Strength workouts attach rest/recovery steps as rest_sec on the preceding exercise.
        # Cardio repeat groups also attach trailing recovery/rest inside the round as rest_sec on the interval,
        # while standalone rest steps *between* cardio repeat blocks stay visible as their own Rest block!
        if step_type_key in ("rest", "recovery"):
            rest_sec = int(round(float(end_val))) if end_cond_key == "time" and end_val else 60
            if is_strength:
                if exercises:
                    exercises[-1]["rest_sec"] = rest_sec
                continue
            if in_repeat_group and exercises:
                exercises[-1]["rest_sec"] = rest_sec
                continue
            # Standalone cardio rest block (e.g. "Hvile 1:00" between interval blocks)
            exercises.append(
                {
                    "set_type": "rest",
                    "garmin_category": "CARDIO",
                    "garmin_exercise_name": "",
                    "display_name": "Recovery" if step_type_key == "recovery" else "Rest",
                    "target_type": "time" if end_cond_key == "time" and end_val else "lap_button",
                    "target_duration_sec": rest_sec if end_cond_key == "time" and end_val else None,
                    "target_distance_m": None,
                    "target_summary": None,
                    "target_reps": None,
                    "target_weight_kg": None,
                    "rest_sec": 0,
                    "notes": description,
                }
            )
            continue

        category = (step.get("category") or "UNKNOWN").strip().upper()
        exercise_name = (step.get("exerciseName") or "").strip().upper()

        if is_strength:
            set_type = "warmup" if step_type_key == "warmup" else "working"
            target_reps = int(round(float(end_val))) if end_cond_key == "reps" and end_val else None
            target_duration = int(round(float(end_val))) if end_cond_key == "time" and end_val else None

            weight_val = step.get("weightValue")
            weight_kg: float | None = None
            if weight_val is not None:
                weight_unit = (step.get("weightUnit") or {}).get("unitKey", "kilogram")
                w = float(weight_val)
                if weight_unit == "pound":
                    w = round(w * 0.45359237, 2)
                weight_kg = w if w > 0 else 0.0

            exercises.append(
                {
                    "set_type": set_type,
                    "garmin_category": category,
                    "garmin_exercise_name": exercise_name,
                    "display_name": format_exercise_label(category, exercise_name),
                    "target_type": "time" if (target_duration and not target_reps) else "reps",
                    "target_duration_sec": target_duration,
                    "target_distance_m": None,
                    "target_summary": _format_target_summary(step),
                    "target_reps": target_reps,
                    "target_weight_kg": weight_kg,
                    "rest_sec": 90,
                    "notes": description,
                }
            )
        else:
            # Running, rowing, cardio, cycling, etc. — time / distance / pace targets, no weight/reps
            if step_type_key == "warmup":
                set_type = "warmup"
            elif step_type_key == "cooldown":
                set_type = "cooldown"
            else:
                set_type = "working"

            avg_mps = _avg_target_mps(step)
            if end_cond_key == "time" and end_val:
                target_type = "time"
                target_duration = int(round(float(end_val)))
                # Estimate interval distance in meters from target pace so treadmill km starts populated
                target_distance = round(target_duration * avg_mps, 1) if avg_mps else None
            elif end_cond_key == "distance" and end_val:
                target_type = "distance"
                target_distance = round(float(end_val), 1)
                target_duration = int(round(target_distance / avg_mps)) if avg_mps else None
            else:
                target_type = "lap_button"
                target_duration = None
                target_distance = None

            label = _cardio_step_label(step_type_key, sport_key, category, exercise_name, description)
            exercises.append(
                {
                    "set_type": set_type,
                    "garmin_category": category if category != "UNKNOWN" else "CARDIO",
                    "garmin_exercise_name": exercise_name,
                    "display_name": label,
                    "target_type": target_type,
                    "target_duration_sec": target_duration,
                    "target_distance_m": target_distance,
                    "target_summary": _format_target_summary(step),
                    "target_reps": None,
                    "target_weight_kg": None,
                    "rest_sec": 0,
                    "notes": description,
                }
            )

    return exercises


def parse_garmin_workout(raw: dict[str, Any]) -> dict[str, Any]:
    """Convert raw Garmin Connect workout detail payload into okterV2 normalized format."""
    sport_key = (raw.get("sportType") or {}).get("sportTypeKey") or "strength_training"
    is_strength = sport_key == "strength_training"
    blocks: list[dict[str, Any]] = []

    for segment in raw.get("workoutSegments") or []:
        steps = segment.get("workoutSteps") or []
        standalone_buffer: list[dict[str, Any]] = []

        def flush_standalone() -> None:
            if not standalone_buffer:
                return
            parsed = _parse_step_sequence(standalone_buffer, sport_key, in_repeat_group=False)
            standalone_buffer.clear()
            for ex in parsed:
                if ex["set_type"] == "warmup":
                    lbl = "Warmup"
                elif ex["set_type"] == "cooldown":
                    lbl = "Cooldown"
                elif ex["set_type"] == "rest":
                    lbl = ex["display_name"]
                else:
                    lbl = ex["display_name"]
                blocks.append(
                    {
                        "type": "single",
                        "rounds": 1,
                        "label": lbl,
                        "exercises": [ex],
                    }
                )

        for step in steps:
            if step.get("type") == "RepeatGroupDTO":
                flush_standalone()
                rounds = max(1, int(step.get("numberOfIterations") or 1))
                parsed = _parse_step_sequence(
                    step.get("workoutSteps") or [],
                    sport_key,
                    in_repeat_group=True,
                )
                if not parsed:
                    continue
                is_warmup = all(ex["set_type"] == "warmup" for ex in parsed)
                if is_strength:
                    if len(parsed) > 1:
                        label = "Warmup Superset" if is_warmup else "Superset"
                    else:
                        label = "Warmup" if is_warmup else parsed[0]["display_name"]
                else:
                    if len(parsed) > 1:
                        label = f"{rounds}× Circuit"
                    else:
                        label = f"{rounds}× {parsed[0]['display_name']}"
                blocks.append(
                    {
                        "type": "repeat",
                        "rounds": rounds,
                        "label": label,
                        "exercises": parsed,
                    }
                )
            else:
                standalone_buffer.append(step)

        flush_standalone()

    return {
        "garmin_workout_id": raw.get("workoutId"),
        "name": raw.get("workoutName") or "Garmin Workout",
        "description": raw.get("description"),
        "sport_type": sport_key,
        "updated_date": raw.get("updatedDate") or raw.get("updateDate"),
        "blocks": blocks,
    }
