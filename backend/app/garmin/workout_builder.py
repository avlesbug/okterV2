"""Build & round-trip Garmin Connect workout payloads (ExecutableStepDTO / RepeatGroupDTO).

Supports all Garmin Connect sport types, step types, end conditions, intensity targets,
exercise categories/subtypes, weights (in kg, matching Garmin workout-service), notes,
repeat groups, supersets, and skipLastRestStep.
"""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field

from app.garmin.exercises import format_exercise_label

SPORT_TYPES: dict[str, dict[str, Any]] = {
    "strength_training": {"sportTypeId": 5, "sportTypeKey": "strength_training", "displayOrder": 3},
    "running": {"sportTypeId": 1, "sportTypeKey": "running", "displayOrder": 1},
    "cycling": {"sportTypeId": 2, "sportTypeKey": "cycling", "displayOrder": 2},
    "cardio_training": {"sportTypeId": 6, "sportTypeKey": "cardio_training", "displayOrder": 6},
    "hiit": {"sportTypeId": 9, "sportTypeKey": "hiit", "displayOrder": 7},
    "swimming": {"sportTypeId": 4, "sportTypeKey": "swimming", "displayOrder": 4},
    "yoga": {"sportTypeId": 7, "sportTypeKey": "yoga", "displayOrder": 8},
    "pilates": {"sportTypeId": 8, "sportTypeKey": "pilates", "displayOrder": 9},
    "mobility": {"sportTypeId": 11, "sportTypeKey": "mobility", "displayOrder": 10},
    "other": {"sportTypeId": 3, "sportTypeKey": "other", "displayOrder": 13},
}

STEP_TYPES: dict[str, dict[str, Any]] = {
    "warmup": {"stepTypeId": 1, "stepTypeKey": "warmup", "displayOrder": 1},
    "cooldown": {"stepTypeId": 2, "stepTypeKey": "cooldown", "displayOrder": 2},
    "interval": {"stepTypeId": 3, "stepTypeKey": "interval", "displayOrder": 3},
    "recovery": {"stepTypeId": 4, "stepTypeKey": "recovery", "displayOrder": 4},
    "rest": {"stepTypeId": 5, "stepTypeKey": "rest", "displayOrder": 5},
    "repeat": {"stepTypeId": 6, "stepTypeKey": "repeat", "displayOrder": 6},
    "other": {"stepTypeId": 7, "stepTypeKey": "other", "displayOrder": 7},
}

CONDITION_TYPES: dict[str, dict[str, Any]] = {
    "lap_button": {"conditionTypeId": 1, "conditionTypeKey": "lap.button", "displayOrder": 1, "displayable": True},
    "time": {"conditionTypeId": 2, "conditionTypeKey": "time", "displayOrder": 2, "displayable": True},
    "distance": {"conditionTypeId": 3, "conditionTypeKey": "distance", "displayOrder": 3, "displayable": True},
    "calories": {"conditionTypeId": 4, "conditionTypeKey": "calories", "displayOrder": 4, "displayable": True},
    "heart_rate": {"conditionTypeId": 6, "conditionTypeKey": "heart.rate", "displayOrder": 6, "displayable": True},
    "iterations": {"conditionTypeId": 7, "conditionTypeKey": "iterations", "displayOrder": 7, "displayable": False},
    "reps": {"conditionTypeId": 10, "conditionTypeKey": "reps", "displayOrder": 10, "displayable": True},
}

TARGET_TYPES: dict[str, dict[str, Any]] = {
    "no_target": {"workoutTargetTypeId": 1, "workoutTargetTypeKey": "no.target", "displayOrder": 1},
    "power_zone": {"workoutTargetTypeId": 2, "workoutTargetTypeKey": "power.zone", "displayOrder": 2},
    "power_custom": {"workoutTargetTypeId": 2, "workoutTargetTypeKey": "power.zone", "displayOrder": 2},
    "cadence": {"workoutTargetTypeId": 3, "workoutTargetTypeKey": "cadence", "displayOrder": 3},
    "hr_zone": {"workoutTargetTypeId": 4, "workoutTargetTypeKey": "heart.rate.zone", "displayOrder": 4},
    "hr_custom": {"workoutTargetTypeId": 4, "workoutTargetTypeKey": "heart.rate.zone", "displayOrder": 4},
    "speed": {"workoutTargetTypeId": 5, "workoutTargetTypeKey": "speed.zone", "displayOrder": 5},
    "pace": {"workoutTargetTypeId": 6, "workoutTargetTypeKey": "pace.zone", "displayOrder": 6},
}

WEIGHT_UNIT_KG = {"unitId": 8, "unitKey": "kilogram", "factor": 1000.0}
DEFAULT_STROKE = {"strokeTypeId": 0, "strokeTypeKey": None, "displayOrder": 0}
DEFAULT_EQUIPMENT = {"equipmentTypeId": 0, "equipmentTypeKey": None, "displayOrder": 0}

EXERCISE_SPORTS = {"strength_training", "cardio_training", "hiit", "yoga", "pilates", "mobility"}


class GarminBuilderStepIn(BaseModel):
    kind: Literal["warmup", "interval", "recovery", "rest", "cooldown", "other"] = "interval"
    duration_type: Literal["lap_button", "time", "distance", "reps", "calories", "heart_rate"] = "lap_button"
    duration_value: float | None = None
    duration_compare: Literal["gt", "lt"] | None = None
    target_type: Literal[
        "no_target",
        "pace",
        "speed",
        "hr_zone",
        "hr_custom",
        "cadence",
        "power_zone",
        "power_custom",
    ] = "no_target"
    # For pace: sec/km (target_low = faster sec/km, target_high = slower sec/km)
    # For speed: km/h; for hr_custom: bpm; for cadence: spm/rpm; for power_custom: watts
    target_low: float | None = None
    target_high: float | None = None
    target_zone: int | None = None
    category: str | None = None
    exercise_name: str | None = None
    display_name: str | None = None
    weight_kg: float | None = None
    notes: str | None = Field(default=None, max_length=400)


class GarminBuilderBlockIn(BaseModel):
    kind: Literal["step", "repeat"] = "step"
    iterations: int = Field(default=1, ge=1, le=50)
    skip_last_rest: bool = False
    steps: list[GarminBuilderStepIn] = Field(min_length=1)


class GarminWorkoutDraftIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=1000)
    sport_type: str = "strength_training"
    blocks: list[GarminBuilderBlockIn] = Field(min_length=1)


def _pace_sec_to_mps(sec_per_km: float) -> float:
    return round(1000.0 / max(1.0, sec_per_km), 6)


def _mps_to_pace_sec(mps: float) -> int:
    return int(round(1000.0 / max(0.01, mps)))


def _estimate_step_duration_sec(step: GarminBuilderStepIn) -> int:
    if step.duration_type == "time" and step.duration_value:
        return max(1, int(round(step.duration_value)))
    if step.duration_type == "reps" and step.duration_value:
        return max(10, int(round(step.duration_value * 3.5)))
    if step.duration_type == "distance" and step.duration_value:
        # Estimate using pace/speed target if given, else ~5:00/km (3.33 m/s)
        mps = 3.33
        if step.target_type == "pace" and (step.target_low or step.target_high):
            vals = [v for v in (step.target_low, step.target_high) if v and v > 0]
            if vals:
                mps = 1000.0 / (sum(vals) / len(vals))
        elif step.target_type == "speed" and (step.target_low or step.target_high):
            vals = [v for v in (step.target_low, step.target_high) if v and v > 0]
            if vals:
                mps = (sum(vals) / len(vals)) / 3.6
        return max(10, int(round(step.duration_value / max(0.2, mps))))
    if step.duration_type == "calories" and step.duration_value:
        return max(30, int(round(step.duration_value * 6)))
    return 60 if step.kind in ("rest", "recovery") else 180


def _build_executable_step(
    step: GarminBuilderStepIn,
    step_order: int,
    child_step_id: int | None,
    sport_type: str,
) -> dict[str, Any]:
    step_type_obj = STEP_TYPES.get(step.kind, STEP_TYPES["interval"])
    cond_obj = CONDITION_TYPES.get(step.duration_type, CONDITION_TYPES["lap_button"])

    end_val: float | None = None
    end_compare: str = ""
    if step.duration_type != "lap_button" and step.duration_value is not None and step.duration_value > 0:
        end_val = float(step.duration_value)
        if step.duration_type == "heart_rate":
            end_compare = step.duration_compare or "gt"

    target_obj = TARGET_TYPES.get(step.target_type, TARGET_TYPES["no_target"])
    target_v1: float | None = None
    target_v2: float | None = None
    zone_num: int | None = None

    if step.target_type == "pace":
        vals = [float(v) for v in (step.target_low, step.target_high) if v is not None and v > 0]
        if vals:
            # Faster pace (smaller sec/km) -> larger m/s -> targetValueOne
            fast_sec = min(vals)
            slow_sec = max(vals)
            target_v1 = _pace_sec_to_mps(fast_sec)
            target_v2 = _pace_sec_to_mps(slow_sec)
        else:
            target_obj = TARGET_TYPES["no_target"]
    elif step.target_type == "speed":
        vals = [float(v) for v in (step.target_low, step.target_high) if v is not None and v > 0]
        if vals:
            target_v1 = round(min(vals) / 3.6, 4)
            target_v2 = round(max(vals) / 3.6, 4)
        else:
            target_obj = TARGET_TYPES["no_target"]
    elif step.target_type == "hr_zone":
        if step.target_zone is not None and 1 <= step.target_zone <= 5:
            zone_num = int(step.target_zone)
        else:
            target_obj = TARGET_TYPES["no_target"]
    elif step.target_type == "hr_custom":
        vals = [float(v) for v in (step.target_low, step.target_high) if v is not None and v > 0]
        if vals:
            target_v1 = float(min(vals))
            target_v2 = float(max(vals))
        else:
            target_obj = TARGET_TYPES["no_target"]
    elif step.target_type == "cadence":
        vals = [float(v) for v in (step.target_low, step.target_high) if v is not None and v > 0]
        if vals:
            target_v1 = float(min(vals))
            target_v2 = float(max(vals))
        else:
            target_obj = TARGET_TYPES["no_target"]
    elif step.target_type == "power_zone":
        if step.target_zone is not None and 1 <= step.target_zone <= 7:
            zone_num = int(step.target_zone)
        else:
            target_obj = TARGET_TYPES["no_target"]
    elif step.target_type == "power_custom":
        vals = [float(v) for v in (step.target_low, step.target_high) if v is not None and v > 0]
        if vals:
            target_v1 = float(min(vals))
            target_v2 = float(max(vals))
        else:
            target_obj = TARGET_TYPES["no_target"]

    dto: dict[str, Any] = {
        "type": "ExecutableStepDTO",
        "stepOrder": step_order,
        "stepType": dict(step_type_obj),
        "childStepId": child_step_id,
        "description": step.notes.strip() if step.notes and step.notes.strip() else None,
        "endCondition": dict(cond_obj),
        "endConditionValue": end_val,
        "endConditionCompare": end_compare or None,
        "targetType": dict(target_obj),
        "targetValueOne": target_v1,
        "targetValueTwo": target_v2,
        "zoneNumber": zone_num,
        "strokeType": dict(DEFAULT_STROKE),
        "equipmentType": dict(DEFAULT_EQUIPMENT),
    }

    # Exercise category/name and weight (only on non-rest steps in exercise-based sports or when explicitly provided)
    cat = (step.category or "").strip().upper()
    ex_name = (step.exercise_name or "").strip().upper()
    if step.kind not in ("rest", "recovery") and cat and cat not in ("UNKNOWN", "CARDIO"):
        dto["category"] = cat
        dto["exerciseName"] = ex_name or None
    elif step.kind not in ("rest", "recovery") and sport_type == "strength_training":
        # Garmin strength steps with custom name still benefit from description fallback
        if step.display_name and not dto["description"]:
            dto["description"] = step.display_name.strip()

    if step.kind not in ("rest", "recovery") and step.weight_kg is not None and step.weight_kg > 0:
        dto["weightValue"] = round(float(step.weight_kg), 2)
        dto["weightUnit"] = dict(WEIGHT_UNIT_KG)

    return dto


def build_garmin_workout_payload(draft: GarminWorkoutDraftIn) -> dict[str, Any]:
    """Convert a GarminWorkoutDraftIn into a Garmin Connect /workout-service/workout payload."""
    sport_key = draft.sport_type if draft.sport_type in SPORT_TYPES else "other"
    sport_obj = dict(SPORT_TYPES[sport_key])

    workout_steps: list[dict[str, Any]] = []
    step_order = 1
    repeat_id = 0
    total_estimated_sec = 0

    for block in draft.blocks:
        if block.kind == "repeat" and (block.iterations > 1 or len(block.steps) > 1 or sport_key == "strength_training"):
            repeat_id += 1
            group_order = step_order
            step_order += 1
            child_dtos: list[dict[str, Any]] = []
            block_round_sec = 0
            for idx, st in enumerate(block.steps):
                child_dtos.append(_build_executable_step(st, step_order, repeat_id, sport_key))
                step_order += 1
                st_sec = _estimate_step_duration_sec(st)
                block_round_sec += st_sec
                if (
                    block.skip_last_rest
                    and idx == len(block.steps) - 1
                    and st.kind in ("rest", "recovery")
                    and block.iterations > 1
                ):
                    total_estimated_sec -= st_sec

            total_estimated_sec += block_round_sec * block.iterations
            group_dto: dict[str, Any] = {
                "type": "RepeatGroupDTO",
                "stepOrder": group_order,
                "stepType": dict(STEP_TYPES["repeat"]),
                "childStepId": repeat_id,
                "numberOfIterations": block.iterations,
                "workoutSteps": child_dtos,
                "endCondition": dict(CONDITION_TYPES["iterations"]),
                "endConditionValue": float(block.iterations),
                "smartRepeat": False,
                "skipLastRestStep": bool(block.skip_last_rest) if block.skip_last_rest else None,
            }
            workout_steps.append(group_dto)
        else:
            for st in block.steps:
                workout_steps.append(_build_executable_step(st, step_order, None, sport_key))
                step_order += 1
                total_estimated_sec += _estimate_step_duration_sec(st)

    payload: dict[str, Any] = {
        "workoutName": draft.name.strip(),
        "description": draft.description.strip() if draft.description and draft.description.strip() else None,
        "sportType": sport_obj,
        "estimatedDurationInSecs": max(60, total_estimated_sec),
        "workoutSegments": [
            {
                "segmentOrder": 1,
                "sportType": dict(sport_obj),
                "workoutSteps": workout_steps,
            }
        ],
    }
    return payload


def _raw_step_to_builder_step(step: dict[str, Any]) -> dict[str, Any]:
    step_type_key = (step.get("stepType") or {}).get("stepTypeKey") or "interval"
    kind = step_type_key if step_type_key in ("warmup", "interval", "recovery", "rest", "cooldown", "other") else "interval"

    cond_key = (step.get("endCondition") or {}).get("conditionTypeKey") or "lap.button"
    cond_val = step.get("endConditionValue")
    cond_compare = step.get("endConditionCompare") or None

    cond_map = {
        "lap.button": "lap_button",
        "time": "time",
        "distance": "distance",
        "reps": "reps",
        "calories": "calories",
        "heart.rate": "heart_rate",
    }
    duration_type = cond_map.get(cond_key, "lap_button")
    duration_value: float | None = None
    if duration_type != "lap_button" and cond_val is not None and float(cond_val) > 0:
        duration_value = round(float(cond_val), 2)

    target_key = (step.get("targetType") or {}).get("workoutTargetTypeKey") or "no.target"
    v1 = step.get("targetValueOne")
    v2 = step.get("targetValueTwo")
    zone = step.get("zoneNumber")

    target_type = "no_target"
    target_low: float | None = None
    target_high: float | None = None
    target_zone: int | None = None

    if target_key == "pace.zone":
        speeds = [float(v) for v in (v1, v2) if v is not None and float(v) > 0]
        if speeds:
            target_type = "pace"
            target_low = float(_mps_to_pace_sec(max(speeds)))
            target_high = float(_mps_to_pace_sec(min(speeds)))
    elif target_key == "speed.zone":
        speeds = [round(float(v) * 3.6, 1) for v in (v1, v2) if v is not None and float(v) > 0]
        if speeds:
            target_type = "speed"
            target_low = min(speeds)
            target_high = max(speeds)
    elif target_key == "heart.rate.zone":
        if zone:
            target_type = "hr_zone"
            target_zone = int(zone)
        else:
            vals = [float(int(round(float(v)))) for v in (v1, v2) if v is not None and float(v) > 0]
            if vals:
                target_type = "hr_custom"
                target_low = min(vals)
                target_high = max(vals)
    elif target_key == "cadence":
        vals = [float(int(round(float(v)))) for v in (v1, v2) if v is not None and float(v) > 0]
        if vals:
            target_type = "cadence"
            target_low = min(vals)
            target_high = max(vals)
    elif target_key == "power.zone":
        if zone:
            target_type = "power_zone"
            target_zone = int(zone)
        else:
            vals = [float(int(round(float(v)))) for v in (v1, v2) if v is not None and float(v) > 0]
            if vals:
                target_type = "power_custom"
                target_low = min(vals)
                target_high = max(vals)

    category = (step.get("category") or "").strip().upper() or None
    exercise_name = (step.get("exerciseName") or "").strip().upper() or None
    display_name = format_exercise_label(category or "", exercise_name or "") if category else None

    weight_kg: float | None = None
    raw_weight = step.get("weightValue")
    if raw_weight is not None and float(raw_weight) > 0:
        w = float(raw_weight)
        unit_key = (step.get("weightUnit") or {}).get("unitKey", "kilogram")
        if unit_key == "pound":
            w = round(w * 0.45359237, 2)
        weight_kg = round(w, 2)

    return {
        "kind": kind,
        "duration_type": duration_type,
        "duration_value": duration_value,
        "duration_compare": cond_compare if cond_compare in ("gt", "lt") else None,
        "target_type": target_type,
        "target_low": target_low,
        "target_high": target_high,
        "target_zone": target_zone,
        "category": category,
        "exercise_name": exercise_name,
        "display_name": display_name,
        "weight_kg": weight_kg,
        "notes": step.get("description"),
    }


def raw_garmin_to_builder_draft(raw: dict[str, Any]) -> dict[str, Any]:
    """Convert raw Garmin Connect workout detail JSON into editable builder blocks."""
    sport_key = (raw.get("sportType") or {}).get("sportTypeKey") or "strength_training"
    blocks: list[dict[str, Any]] = []

    for segment in raw.get("workoutSegments") or []:
        for step in segment.get("workoutSteps") or []:
            if step.get("type") == "RepeatGroupDTO":
                child_steps = [
                    _raw_step_to_builder_step(sub)
                    for sub in (step.get("workoutSteps") or [])
                    if sub.get("type") == "ExecutableStepDTO"
                ]
                if not child_steps:
                    continue
                blocks.append(
                    {
                        "kind": "repeat",
                        "iterations": max(1, int(step.get("numberOfIterations") or 1)),
                        "skip_last_rest": bool(step.get("skipLastRestStep")),
                        "steps": child_steps,
                    }
                )
            elif step.get("type") == "ExecutableStepDTO":
                blocks.append(
                    {
                        "kind": "step",
                        "iterations": 1,
                        "skip_last_rest": False,
                        "steps": [_raw_step_to_builder_step(step)],
                    }
                )

    return {
        "garmin_workout_id": raw.get("workoutId"),
        "name": raw.get("workoutName") or "Garmin Workout",
        "description": raw.get("description"),
        "sport_type": sport_key,
        "blocks": blocks,
    }
