"""Backend unit & integration tests for auth, Garmin parser, FIT builder, sessions, and progression."""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import pytest
from garmin_fit_sdk import Decoder, Stream
from httpx import ASGITransport, AsyncClient

from app.config import get_settings
from app.db.models import WorkoutSchedule
from app.db.session import init_db, reset_engine
from app.garmin.fit_builder import FitSetInput, build_strength_fit_file
from app.garmin.parser import parse_garmin_workout
from app.garmin.workout_builder import (
    GarminBuilderBlockIn,
    GarminBuilderStepIn,
    GarminWorkoutDraftIn,
    build_garmin_workout_payload,
    raw_garmin_to_builder_draft,
)
from app.main import create_app
from app.schedules.engine import expand_schedule_occurrences


@pytest.fixture
async def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    db_file = tmp_path / "test_okter.db"
    monkeypatch.setenv("DATABASE_URL", f"sqlite+aiosqlite:///{db_file}")
    monkeypatch.setenv("SECRET_KEY", "test-secret-key-for-okterv2-pytest-1234567890")
    monkeypatch.setenv("COOKIE_SECURE", "false")
    get_settings.cache_clear()
    reset_engine()

    await init_db()
    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://testserver") as ac:
        yield ac

    reset_engine()
    get_settings.cache_clear()


def test_schedule_recurrence_expansion():
    # 1. Single date
    s_once = WorkoutSchedule(
        user_id=1, title="Test Once", recurrence_type="once", start_date="2027-01-10", active=True
    )
    assert expand_schedule_occurrences(s_once, date(2027, 1, 1), date(2027, 1, 31)) == [date(2027, 1, 10)]

    # 2. Weekly (Mon=0, Thu=3)
    s_weekly = WorkoutSchedule(
        user_id=1,
        title="Upper",
        recurrence_type="weekly",
        start_date="2027-01-01",
        weekdays_json=[0, 3],
        active=True,
    )
    occ_w = expand_schedule_occurrences(s_weekly, date(2027, 1, 1), date(2027, 1, 14))
    assert occ_w == [date(2027, 1, 4), date(2027, 1, 7), date(2027, 1, 11), date(2027, 1, 14)]

    # 3. Every X days (every 3 days starting Jan 2)
    s_interval = WorkoutSchedule(
        user_id=1,
        title="Push/Pull",
        recurrence_type="every_x_days",
        start_date="2027-01-02",
        interval_days=3,
        active=True,
    )
    occ_i = expand_schedule_occurrences(s_interval, date(2027, 1, 1), date(2027, 1, 12))
    assert occ_i == [date(2027, 1, 2), date(2027, 1, 5), date(2027, 1, 8), date(2027, 1, 11)]

    # 4. Monthly on day 31 clamps cleanly to Feb 28 & Apr 30
    s_monthly = WorkoutSchedule(
        user_id=1,
        title="1RM Test",
        recurrence_type="monthly",
        start_date="2027-01-31",
        day_of_month=31,
        active=True,
    )
    occ_m = expand_schedule_occurrences(s_monthly, date(2027, 1, 1), date(2027, 4, 30))
    assert occ_m == [date(2027, 1, 31), date(2027, 2, 28), date(2027, 3, 31), date(2027, 4, 30)]


def test_parse_running_and_cardio_workouts_without_weight_or_reps(tmp_path: Path):
    raw_run = {
        "workoutId": 1063886532,
        "workoutName": "Fredagsintervaller",
        "sportType": {"sportTypeKey": "running"},
        "workoutSegments": [
            {
                "segmentOrder": 1,
                "workoutSteps": [
                    {
                        "type": "ExecutableStepDTO",
                        "stepType": {"stepTypeKey": "warmup"},
                        "endCondition": {"conditionTypeKey": "lap.button"},
                        "endConditionValue": 0.0,
                        "targetType": {"workoutTargetTypeKey": "no.target"},
                    },
                    {
                        "type": "RepeatGroupDTO",
                        "numberOfIterations": 3,
                        "workoutSteps": [
                            {
                                "type": "ExecutableStepDTO",
                                "stepType": {"stepTypeKey": "interval"},
                                "endCondition": {"conditionTypeKey": "time"},
                                "endConditionValue": 120.0,
                                "targetType": {"workoutTargetTypeKey": "pace.zone"},
                                "targetValueOne": 4.7619048,
                                "targetValueTwo": 4.7393365,
                            },
                            {
                                "type": "ExecutableStepDTO",
                                "stepType": {"stepTypeKey": "recovery"},
                                "endCondition": {"conditionTypeKey": "time"},
                                "endConditionValue": 60.0,
                            },
                        ],
                    },
                    {
                        "type": "ExecutableStepDTO",
                        "stepType": {"stepTypeKey": "rest"},
                        "endCondition": {"conditionTypeKey": "time"},
                        "endConditionValue": 60.0,
                    },
                    {
                        "type": "ExecutableStepDTO",
                        "stepType": {"stepTypeKey": "cooldown"},
                        "endCondition": {"conditionTypeKey": "lap.button"},
                        "endConditionValue": 0.0,
                    },
                ],
            }
        ],
    }

    parsed = parse_garmin_workout(raw_run)
    assert parsed["sport_type"] == "running"
    assert len(parsed["blocks"]) == 4  # Warmup, 3x Run, Rest 1:00, Cooldown
    assert parsed["blocks"][0]["exercises"][0]["display_name"] == "Warmup"
    assert parsed["blocks"][0]["exercises"][0]["target_type"] == "lap_button"
    assert parsed["blocks"][0]["exercises"][0]["target_weight_kg"] is None
    assert parsed["blocks"][0]["exercises"][0]["target_reps"] is None

    run_ex = parsed["blocks"][1]["exercises"][0]
    assert run_ex["display_name"] == "Run"
    assert run_ex["target_type"] == "time"
    assert run_ex["target_duration_sec"] == 120
    assert run_ex["target_distance_m"] == pytest.approx(570.1, abs=0.5)
    assert run_ex["target_summary"] == "Tempo · 3:30–3:31 /km"
    assert run_ex["rest_sec"] == 60

    rest_ex = parsed["blocks"][2]["exercises"][0]
    assert rest_ex["display_name"] == "Rest"
    assert rest_ex["target_duration_sec"] == 60

    assert parsed["blocks"][3]["exercises"][0]["display_name"] == "Cooldown"

    # Also verify treadmill_running .FIT file builds cleanly with calibrated distance/time,
    # interval laps, and pace RecordMessages (and no strength SetMessages)
    out_fit = tmp_path / "treadmill_run.fit"
    build_strength_fit_file(
        [
            FitSetInput("CARDIO", "", reps=0, weight_kg=None, duration_sec=600, rest_sec=0, distance_m=1500.0, set_type="warmup"),
            FitSetInput("CARDIO", "", reps=0, weight_kg=None, duration_sec=120, rest_sec=60, distance_m=570.0, set_type="working"),
            FitSetInput("CARDIO", "", reps=0, weight_kg=None, duration_sec=120, rest_sec=60, distance_m=570.0, set_type="working"),
            FitSetInput("CARDIO", "", reps=0, weight_kg=None, duration_sec=300, rest_sec=0, distance_m=750.0, set_type="cooldown"),
        ],
        started_at=datetime(2026, 12, 22, 7, 0, 0, tzinfo=timezone.utc),
        output_path=out_fit,
        sport_type="treadmill_running",
        override_total_distance_m=8420.0,
        override_total_duration_sec=2400,
    )
    assert Decoder(Stream.from_file(str(out_fit))).check_integrity()
    msgs, errors = Decoder(Stream.from_file(str(out_fit))).read()
    assert errors == []
    sess = msgs["session_mesgs"][0]
    assert sess["sport"] == "running"
    assert sess["sub_sport"] == "treadmill"
    assert sess["total_distance"] == pytest.approx(8420.0, abs=1.0)
    assert sess["total_elapsed_time"] == pytest.approx(2400.0, abs=1.0)
    assert sess["enhanced_avg_speed"] == pytest.approx(8420.0 / 2400.0, abs=0.05)
    assert "set_mesgs" not in msgs
    assert len(msgs["lap_mesgs"]) == 6  # warmup + 2*(interval + recovery) + cooldown
    assert msgs["lap_mesgs"][0]["intensity"] == "warmup"
    assert msgs["lap_mesgs"][1]["intensity"] == "interval"
    assert msgs["lap_mesgs"][2]["intensity"] == "recovery"
    assert msgs["lap_mesgs"][-1]["intensity"] == "cooldown"
    assert len(msgs["record_mesgs"]) > 100
    assert msgs["record_mesgs"][-1]["distance"] == pytest.approx(8420.0, abs=1.0)


def test_parse_garmin_workout_supersets_and_warmups():
    raw = {
        "workoutId": 1712602696,
        "workoutName": "Overkropp B",
        "sportType": {"sportTypeKey": "strength_training"},
        "workoutSegments": [
            {
                "segmentOrder": 1,
                "workoutSteps": [
                    {
                        "type": "RepeatGroupDTO",
                        "numberOfIterations": 1,
                        "workoutSteps": [
                            {
                                "type": "ExecutableStepDTO",
                                "stepType": {"stepTypeKey": "warmup"},
                                "category": "BENCH_PRESS",
                                "exerciseName": "INCLINE_BARBELL_BENCH_PRESS",
                                "endCondition": {"conditionTypeKey": "lap.button"},
                                "endConditionValue": 0.0,
                                "weightValue": 0.0,
                            },
                            {
                                "type": "ExecutableStepDTO",
                                "stepType": {"stepTypeKey": "rest"},
                                "endCondition": {"conditionTypeKey": "time"},
                                "endConditionValue": 60.0,
                            },
                        ],
                    },
                    {
                        "type": "RepeatGroupDTO",
                        "numberOfIterations": 3,
                        "workoutSteps": [
                            {
                                "type": "ExecutableStepDTO",
                                "stepType": {"stepTypeKey": "interval"},
                                "category": "ROW",
                                "exerciseName": "SEATED_CABLE_ROW",
                                "endCondition": {"conditionTypeKey": "reps"},
                                "endConditionValue": 8.0,
                                "weightValue": 80.0,
                                "weightUnit": {"unitKey": "kilogram"},
                            },
                            {
                                "type": "ExecutableStepDTO",
                                "stepType": {"stepTypeKey": "rest"},
                                "endCondition": {"conditionTypeKey": "time"},
                                "endConditionValue": 60.0,
                            },
                            {
                                "type": "ExecutableStepDTO",
                                "stepType": {"stepTypeKey": "interval"},
                                "category": "LATERAL_RAISE",
                                "exerciseName": "",
                                "endCondition": {"conditionTypeKey": "reps"},
                                "endConditionValue": 10.0,
                                "weightValue": 9.0,
                                "weightUnit": {"unitKey": "kilogram"},
                            },
                            {
                                "type": "ExecutableStepDTO",
                                "stepType": {"stepTypeKey": "rest"},
                                "endCondition": {"conditionTypeKey": "time"},
                                "endConditionValue": 90.0,
                            },
                        ],
                    },
                ],
            }
        ],
    }

    parsed = parse_garmin_workout(raw)
    assert parsed["name"] == "Overkropp B"
    assert len(parsed["blocks"]) == 2
    assert parsed["blocks"][0]["exercises"][0]["set_type"] == "warmup"
    assert parsed["blocks"][0]["exercises"][0]["rest_sec"] == 60
    assert parsed["blocks"][1]["label"] == "Superset"
    assert parsed["blocks"][1]["rounds"] == 3
    assert len(parsed["blocks"][1]["exercises"]) == 2
    assert parsed["blocks"][1]["exercises"][0]["target_weight_kg"] == 80.0
    assert parsed["blocks"][1]["exercises"][1]["garmin_category"] == "LATERAL_RAISE"
    assert parsed["blocks"][1]["exercises"][1]["garmin_exercise_name"] == ""
    assert parsed["blocks"][1]["exercises"][1]["display_name"] == "Lateral Raise"


def test_garmin_workout_builder_round_trip():
    # 1. Strength workout with warmup, weighted superset, rest, and notes
    strength_draft = GarminWorkoutDraftIn(
        name="Push Day",
        description="Heavy upper push",
        sport_type="strength_training",
        blocks=[
            GarminBuilderBlockIn(
                kind="step",
                iterations=1,
                steps=[
                    GarminBuilderStepIn(
                        kind="warmup",
                        duration_type="lap_button",
                        category="BENCH_PRESS",
                        exercise_name="BARBELL_BENCH_PRESS",
                        display_name="Barbell Bench Press",
                    )
                ],
            ),
            GarminBuilderBlockIn(
                kind="repeat",
                iterations=3,
                steps=[
                    GarminBuilderStepIn(
                        kind="interval",
                        duration_type="reps",
                        duration_value=8,
                        category="BENCH_PRESS",
                        exercise_name="INCLINE_BARBELL_BENCH_PRESS",
                        weight_kg=75.5,
                        notes="2s eccentric",
                    ),
                    GarminBuilderStepIn(
                        kind="interval",
                        duration_type="reps",
                        duration_value=12,
                        category="LATERAL_RAISE",
                        exercise_name="",
                        weight_kg=10.0,
                    ),
                    GarminBuilderStepIn(kind="rest", duration_type="time", duration_value=90),
                ],
            ),
        ],
    )
    payload = build_garmin_workout_payload(strength_draft)
    assert payload["workoutName"] == "Push Day"
    assert payload["sportType"]["sportTypeKey"] == "strength_training"
    seg_steps = payload["workoutSegments"][0]["workoutSteps"]
    assert len(seg_steps) == 2
    assert seg_steps[1]["type"] == "RepeatGroupDTO"
    assert seg_steps[1]["numberOfIterations"] == 3
    # Weight MUST be stored in kg (75.5, not 75500!) matching Garmin workout-service
    incline_step = seg_steps[1]["workoutSteps"][0]
    assert incline_step["weightValue"] == 75.5
    assert incline_step["weightUnit"]["unitKey"] == "kilogram"
    assert incline_step["description"] == "2s eccentric"

    # Round-trip back into editor draft & parser
    parsed = parse_garmin_workout(payload)
    assert len(parsed["blocks"]) == 2
    assert parsed["blocks"][1]["label"] == "Superset"
    assert parsed["blocks"][1]["exercises"][0]["target_weight_kg"] == 75.5
    rt = raw_garmin_to_builder_draft(payload)
    assert rt["blocks"][1]["iterations"] == 3
    assert rt["blocks"][1]["steps"][0]["weight_kg"] == 75.5
    assert rt["blocks"][1]["steps"][0]["notes"] == "2s eccentric"

    # 2. Running workout with pace range, HR zone, skip_last_rest, distance
    run_draft = GarminWorkoutDraftIn(
        name="4x1km Threshold",
        sport_type="running",
        blocks=[
            GarminBuilderBlockIn(
                kind="step",
                iterations=1,
                steps=[
                    GarminBuilderStepIn(
                        kind="warmup",
                        duration_type="time",
                        duration_value=600,
                        target_type="hr_zone",
                        target_zone=2,
                    )
                ],
            ),
            GarminBuilderBlockIn(
                kind="repeat",
                iterations=4,
                skip_last_rest=True,
                steps=[
                    GarminBuilderStepIn(
                        kind="interval",
                        duration_type="distance",
                        duration_value=1000,
                        target_type="pace",
                        target_low=240,  # 4:00 /km
                        target_high=255,  # 4:15 /km
                    ),
                    GarminBuilderStepIn(kind="recovery", duration_type="time", duration_value=120),
                ],
            ),
        ],
    )
    run_payload = build_garmin_workout_payload(run_draft)
    run_steps = run_payload["workoutSegments"][0]["workoutSteps"]
    assert run_steps[0]["zoneNumber"] == 2
    assert run_steps[1]["skipLastRestStep"] is True
    interval_dto = run_steps[1]["workoutSteps"][0]
    assert interval_dto["targetType"]["workoutTargetTypeKey"] == "pace.zone"
    assert round(interval_dto["targetValueOne"], 3) == round(1000 / 240, 3)
    assert round(interval_dto["targetValueTwo"], 3) == round(1000 / 255, 3)
    rt_run = raw_garmin_to_builder_draft(run_payload)
    assert rt_run["blocks"][1]["skip_last_rest"] is True
    assert rt_run["blocks"][1]["steps"][0]["target_type"] == "pace"
    assert rt_run["blocks"][1]["steps"][0]["target_low"] == 240.0
    assert rt_run["blocks"][1]["steps"][0]["target_high"] == 255.0


def test_fit_builder_handles_category_only_and_bodyweight(tmp_path: Path):
    out_file = tmp_path / "test_workout.fit"
    sets = [
        FitSetInput("BENCH_PRESS", "INCLINE_BARBELL_BENCH_PRESS", reps=8, weight_kg=75.0, duration_sec=35, rest_sec=60),
        FitSetInput("PULL_UP", "PULL_UP", reps=10, weight_kg=0.0, duration_sec=30, rest_sec=60),
        FitSetInput("LATERAL_RAISE", "", reps=12, weight_kg=9.5, duration_sec=32, rest_sec=0),
    ]
    build_strength_fit_file(sets, started_at=datetime(2026, 12, 4, 9, 0, 0, tzinfo=timezone.utc), output_path=out_file)

    assert Decoder(Stream.from_file(str(out_file))).check_integrity()
    messages, errors = Decoder(Stream.from_file(str(out_file))).read()
    assert errors == []
    active_sets = [s for s in messages["set_mesgs"] if s.get("set_type") == "active"]
    assert len(active_sets) == 3
    assert active_sets[0]["weight"] == 75.0
    assert active_sets[1].get("weight") is None  # bodyweight
    assert active_sets[2]["category"] == "lateral_raise"
    assert active_sets[2]["weight"] == 9.5


@pytest.mark.asyncio
async def test_invite_auth_and_progressive_overload_flow(client: AsyncClient):
    # 1. Bootstrap status
    st = (await client.get("/api/auth/status")).json()
    assert st["needs_bootstrap"] is True

    # 2. First user registers without invite -> becomes admin
    reg = await client.post(
        "/api/auth/register",
        json={"email": "admin@example.com", "password": "password123", "display_name": "Kristian"},
    )
    assert reg.status_code == 201
    assert reg.json()["is_admin"] is True

    # 3. Admin creates an invite for a friend
    inv_resp = await client.post("/api/invites", json={"note": "For Ola"})
    assert inv_resp.status_code == 201
    invite_code = inv_resp.json()["code"]

    # 4. Create a local workout template with weighted + bodyweight superset
    tpl_resp = await client.post(
        "/api/workouts",
        json={
            "name": "Upper Push/Pull",
            "sport_type": "strength_training",
            "blocks": [
                {
                    "type": "repeat",
                    "rounds": 2,
                    "label": "Superset",
                    "exercises": [
                        {
                            "set_type": "working",
                            "garmin_category": "BENCH_PRESS",
                            "garmin_exercise_name": "BARBELL_BENCH_PRESS",
                            "display_name": "Barbell Bench Press",
                            "target_reps": 8,
                            "target_weight_kg": 80.0,
                            "rest_sec": 60,
                        },
                        {
                            "set_type": "working",
                            "garmin_category": "PULL_UP",
                            "garmin_exercise_name": "PULL_UP",
                            "display_name": "Pull Up",
                            "target_reps": 10,
                            "target_weight_kg": 0.0,
                            "rest_sec": 90,
                        },
                    ],
                }
            ],
        },
    )
    assert tpl_resp.status_code == 201
    template_id = tpl_resp.json()["id"]

    # 5. Start session #1 from template and complete all sets hitting targets
    s1 = (await client.post("/api/sessions/start", json={"template_id": template_id})).json()
    assert len(s1["sets"]) == 4  # 2 rounds * 2 exercises
    assert s1["started_at"].endswith("+00:00") or s1["started_at"].endswith("Z")
    assert s1["duration_sec"] < 5

    completed_sets = [{**st_row, "completed": True} for st_row in s1["sets"]]
    fin = await client.post(
        f"/api/sessions/{s1['id']}/finish",
        json={"sets": completed_sets, "sync_to_garmin": False},
    )
    assert fin.status_code == 200
    assert fin.json()["status"] == "completed"
    assert fin.json()["total_reps"] == 36  # (8+10)*2

    # 6. Start session #2 -> progressive overload should suggest +2.5 kg on Bench and +1 rep on Pull Up!
    s2 = (await client.post("/api/sessions/start", json={"template_id": template_id})).json()
    bench_set = s2["sets"][0]
    pullup_set = s2["sets"][1]
    assert bench_set["target_weight_kg"] == 82.5
    assert "+2.5 kg" in (bench_set["progression_note"] or "")
    assert pullup_set["target_reps"] == 11
    assert "+1 rep" in (pullup_set["progression_note"] or "")

    # 7. Dashboard reflects total workouts and active session
    dash = (await client.get("/api/dashboard")).json()
    assert dash["total_workouts"] == 1
    assert dash["active_session"]["id"] == s2["id"]
    assert dash["last_workout"]["name"] == "Upper Push/Pull"

    # 7b. Complete session #2 (progressed to 82.5 kg Bench & 11 reps Pull Up) and verify progression charts API
    completed_s2 = [{**st_row, "completed": True} for st_row in s2["sets"]]
    fin2 = await client.post(
        f"/api/sessions/{s2['id']}/finish",
        json={"sets": completed_s2, "sync_to_garmin": False},
    )
    assert fin2.status_code == 200

    prog_list = (await client.get("/api/progression/exercises")).json()
    assert len(prog_list) == 2
    bench_summary = next(e for e in prog_list if e["garmin_exercise_name"] == "BARBELL_BENCH_PRESS")
    assert bench_summary["sessions_count"] == 2
    assert bench_summary["weight_delta_kg"] == 2.5
    assert bench_summary["best_weight_kg"] == 82.5

    chart_data = (
        await client.get(
            "/api/progression/exercises/chart",
            params={"category": "BENCH_PRESS", "exercise_name": "BARBELL_BENCH_PRESS"},
        )
    ).json()
    assert len(chart_data["points"]) == 2
    assert chart_data["points"][0]["max_weight_kg"] == 80.0
    assert chart_data["points"][1]["max_weight_kg"] == 82.5
    assert chart_data["summary"]["weight_delta_kg"] == 2.5
    assert chart_data["summary"]["e1rm_delta_kg"] > 0

    # 7c. Starting a new session cleans up older empty in-progress sessions, and discarding clears active_session
    blank_s = (await client.post("/api/sessions/start", json={"name": "Abandoned Blank"})).json()
    second_s = (await client.post("/api/sessions/start", json={"name": "Fresh Session"})).json()
    assert second_s["id"] != blank_s["id"]
    del_resp = await client.delete(f"/api/sessions/{second_s['id']}")
    assert del_resp.status_code == 200
    dash_after_discard = (await client.get("/api/dashboard")).json()
    assert dash_after_discard["active_session"] is None

    # 7d. Verify weight brackets (<=10kg -> +1kg, >100kg -> +5kg) & per-exercise override
    rules_list = (await client.get("/api/progression/rules")).json()
    assert len(rules_list) == 1
    assert len(rules_list[0]["weight_tiers"]) == 4

    # Log a light Lateral Raise (9 kg -> should bump by +1 kg to 10 kg) and heavy Squat (120 kg -> +5 kg to 125 kg)
    bracket_tpl = (
        await client.post(
            "/api/workouts",
            json={
                "name": "Brackets Test",
                "blocks": [
                    {
                        "type": "single",
                        "rounds": 1,
                        "label": "Lateral Raise",
                        "exercises": [
                            {
                                "set_type": "working",
                                "garmin_category": "LATERAL_RAISE",
                                "garmin_exercise_name": "",
                                "display_name": "Lateral Raise",
                                "target_reps": 10,
                                "target_weight_kg": 9.0,
                                "rest_sec": 60,
                            }
                        ],
                    },
                    {
                        "type": "single",
                        "rounds": 1,
                        "label": "Squat",
                        "exercises": [
                            {
                                "set_type": "working",
                                "garmin_category": "SQUAT",
                                "garmin_exercise_name": "BARBELL_BACK_SQUAT",
                                "display_name": "Barbell Back Squat",
                                "target_reps": 5,
                                "target_weight_kg": 120.0,
                                "rest_sec": 120,
                            }
                        ],
                    },
                ],
            },
        )
    ).json()

    bs1 = (await client.post("/api/sessions/start", json={"template_id": bracket_tpl["id"]})).json()
    await client.post(
        f"/api/sessions/{bs1['id']}/finish",
        json={"sets": [{**s, "completed": True} for s in bs1["sets"]], "sync_to_garmin": False},
    )

    bs2 = (await client.post("/api/sessions/start", json={"template_id": bracket_tpl["id"]})).json()
    assert bs2["sets"][0]["target_weight_kg"] == 10.0  # 9 + 1 kg (<=10 kg bracket)
    assert bs2["sets"][1]["target_weight_kg"] == 125.0  # 120 + 5 kg (>100 kg bracket)

    # Add a per-exercise override for Squat (+2.5 kg) and verify it beats the >100 kg bracket
    override_resp = await client.put(
        "/api/progression/rules",
        json={
            "garmin_category": "SQUAT",
            "garmin_exercise_name": "BARBELL_BACK_SQUAT",
            "increment_kg": 2.5,
        },
    )
    assert override_resp.status_code == 200
    override_id = override_resp.json()["id"]

    bs3 = (await client.post("/api/sessions/start", json={"template_id": bracket_tpl["id"]})).json()
    assert bs3["sets"][1]["target_weight_kg"] == 122.5  # 120 + 2.5 kg override
    assert (await client.delete(f"/api/progression/rules/{override_id}")).status_code == 200
    await client.delete(f"/api/sessions/{bs3['id']}")

    # 7e. Scheduling API: create recurring schedule and verify it surfaces on Calendar & Home dashboard
    today = date.today()
    sched_resp = await client.post(
        "/api/schedules",
        json={
            "title": "Upper Push/Pull",
            "template_id": template_id,
            "recurrence_type": "every_x_days",
            "start_date": today.isoformat(),
            "interval_days": 3,
        },
    )
    assert sched_resp.status_code == 201
    sched_id = sched_resp.json()["id"]
    assert sched_resp.json()["next_occurrence"] == today.isoformat()

    cal_resp = (await client.get(f"/api/workouts/calendar?year={today.year}&month={today.month}")).json()
    assert any(i.get("schedule_id") == sched_id and i["date"] == today.isoformat() for i in cal_resp["items"])

    dash_with_sched = (await client.get("/api/dashboard?cached_only=true")).json()
    assert dash_with_sched["next_workout"] is not None
    assert dash_with_sched["next_workout"]["title"] == "Upper Push/Pull"
    assert dash_with_sched["next_workout"]["template_id"] == template_id
    assert dash_with_sched["yearly_workout_goal"] is None
    assert dash_with_sched["garmin_stale"] is False

    goal_resp = await client.put("/api/dashboard/goal", json={"yearly_workout_goal": 300})
    assert goal_resp.status_code == 200
    assert goal_resp.json()["yearly_workout_goal"] == 300
    assert (await client.get("/api/dashboard")).json()["yearly_workout_goal"] == 300

    # 7f. Personal PR Goals: lifting PR evaluates against logged bests (120 kg / 150 kg = 80%)
    # and running PR goal persists cleanly
    lift_goal = await client.post(
        "/api/goals",
        json={
            "goal_type": "lifting_pr",
            "title": "Squat",
            "garmin_category": "SQUAT",
            "garmin_exercise_name": "BARBELL_BACK_SQUAT",
            "target_weight_kg": 150,
        },
    )
    assert lift_goal.status_code == 201
    lg = lift_goal.json()
    assert lg["current_best_kg"] == 120.0
    assert lg["target_reps"] == 1
    assert lg["progress_pct"] == 80.0
    assert lg["achieved"] is False

    # Updating target_reps to 5 still qualifies (logged sets were 5 reps),
    # while requiring 10 reps does not match the 5-rep sets
    upd_5 = await client.put(f"/api/goals/{lg['id']}", json={"target_reps": 5})
    assert upd_5.status_code == 200
    assert upd_5.json()["target_reps"] == 5
    assert upd_5.json()["current_best_kg"] == 120.0

    upd_10 = await client.put(f"/api/goals/{lg['id']}", json={"target_reps": 10})
    assert upd_10.status_code == 200
    assert upd_10.json()["target_reps"] == 10
    assert upd_10.json()["current_best_kg"] is None
    assert upd_10.json()["progress_pct"] == 0.0

    run_goal = await client.post(
        "/api/goals",
        json={
            "goal_type": "running_pr",
            "title": "5K Run",
            "garmin_pr_type_id": 3,
            "target_time_sec": 1200,
        },
    )
    assert run_goal.status_code == 201
    assert run_goal.json()["target_time_sec"] == 1200

    dash_goals = (await client.get("/api/dashboard")).json()["goals"]
    assert [g["id"] for g in dash_goals] == [lg["id"], run_goal.json()["id"]]

    # Reorder PR goals and confirm new order persists
    reord = await client.put(
        "/api/goals/reorder",
        json={"goal_ids": [run_goal.json()["id"], lg["id"]]},
    )
    assert reord.status_code == 200
    dash_goals_reordered = (await client.get("/api/dashboard")).json()["goals"]
    assert [g["id"] for g in dash_goals_reordered] == [run_goal.json()["id"], lg["id"]]

    assert (await client.delete(f"/api/goals/{lg['id']}")).status_code == 200
    assert (await client.delete(f"/api/goals/{run_goal.json()['id']}")).status_code == 200

    assert (await client.delete(f"/api/schedules/{sched_id}")).status_code == 200

    # 7g. Rolling 4-week Garmin schedule sync + dedup + unschedule on delete
    import app.routers.schedules as schedules_router

    pushed_batches: list[list[tuple[int, str]]] = []
    unscheduled_ids: list[list[int]] = []
    unscheduled_fallbacks: list[list[tuple[int, str]]] = []

    async def fake_schedule_dates(db, uid, items):
        pushed_batches.append(list(items))
        return {pair: 9000 + i for i, pair in enumerate(items)}

    async def fake_unschedule(db, uid, ids, fallback_matches=None):
        unscheduled_ids.append(list(ids))
        unscheduled_fallbacks.append(list(fallback_matches or []))
        return len(ids) + len(fallback_matches or [])

    orig_sched_fn = schedules_router.schedule_garmin_workout_dates
    orig_unsched_fn = schedules_router.unschedule_garmin_workouts
    schedules_router.schedule_garmin_workout_dates = fake_schedule_dates
    schedules_router.unschedule_garmin_workouts = fake_unschedule
    try:
        g_sched = await client.post(
            "/api/schedules",
            json={
                "title": "Overkropp A",
                "garmin_workout_id": 1712602696,
                "recurrence_type": "weekly",
                "start_date": today.isoformat(),
                "weekdays": [today.weekday()],
                "sync_to_garmin": True,
            },
        )
        assert g_sched.status_code == 201
        gs_body = g_sched.json()
        assert gs_body["sync_to_garmin"] is True
        assert gs_body["garmin_pushed_now"] == 5  # today + 4 weeks (days 0, 7, 14, 21, 28)
        assert gs_body["garmin_synced_count"] == 5
        assert len(pushed_batches) == 1

        # Re-running manual sync pushes 0 duplicates
        resync = await client.post("/api/schedules/sync-garmin")
        assert resync.status_code == 200
        assert resync.json()["pushed_count"] == 0

        # Deleting the rule cleans up all 5 stored Garmin schedule IDs + checks fallback matches
        del_g = await client.delete(f"/api/schedules/{gs_body['id']}")
        assert del_g.status_code == 200
        assert del_g.json()["garmin_unscheduled"] >= 5
        assert len(unscheduled_ids[0]) == 5

        # Deleting a rule whose Garmin schedule IDs were NOT stored still passes fallback_matches
        g_sched_no_ids = await client.post(
            "/api/schedules",
            json={
                "title": "Overkropp B",
                "garmin_workout_id": 1712602697,
                "recurrence_type": "once",
                "start_date": today.isoformat(),
                "sync_to_garmin": False,
            },
        )
        assert g_sched_no_ids.status_code == 201
        del_no_ids = await client.delete(f"/api/schedules/{g_sched_no_ids.json()['id']}")
        assert del_no_ids.status_code == 200
        assert (1712602697, today.isoformat()) in unscheduled_fallbacks[-1]

        # Scheduling in the past is rejected with 400
        past_res = await client.post(
            "/api/schedules",
            json={
                "title": "Past Workout",
                "recurrence_type": "once",
                "start_date": (today - timedelta(days=1)).isoformat(),
            },
        )
        assert past_res.status_code == 400
    finally:
        schedules_router.schedule_garmin_workout_dates = orig_sched_fn
        schedules_router.unschedule_garmin_workouts = orig_unsched_fn

    # 8. Exercise catalog endpoint returns full Garmin catalog with cache headers
    cat_res = await client.get("/api/garmin/exercises/catalog")
    assert cat_res.status_code == 200
    assert "max-age=" in cat_res.headers.get("cache-control", "")
    cat_items = cat_res.json()
    assert len(cat_items) > 500
    assert any(i["category"] == "BENCH_PRESS" for i in cat_items)

    # 9. Registration without invite fails; with invite succeeds; reusing invite fails
    await client.post("/api/auth/logout")
    bad_reg = await client.post(
        "/api/auth/register",
        json={"email": "rando@example.com", "password": "password123", "display_name": "Rando"},
    )
    assert bad_reg.status_code == 403

    good_reg = await client.post(
        "/api/auth/register",
        json={
            "email": "ola@example.com",
            "password": "password123",
            "display_name": "Ola",
            "invite_code": invite_code,
        },
    )
    assert good_reg.status_code == 201
    assert good_reg.json()["is_admin"] is False

    reuse_reg = await client.post(
        "/api/auth/register",
        json={
            "email": "other@example.com",
            "password": "password123",
            "display_name": "Other",
            "invite_code": invite_code,
        },
    )
    assert reuse_reg.status_code == 403
