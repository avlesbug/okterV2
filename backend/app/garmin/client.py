"""Async service wrapping python-garminconnect with per-user encrypted tokens."""

from __future__ import annotations

import asyncio
from concurrent.futures import ThreadPoolExecutor
import json
import tempfile
import time
from dataclasses import dataclass
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any

from garminconnect import Garmin
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.security import decrypt_secret, encrypt_secret
from app.db.models import GarminConnection, utcnow
from app.garmin.fit_builder import FitSetInput, build_strength_fit_file
from app.garmin.parser import parse_garmin_workout
from app.garmin.workout_builder import (
    GarminWorkoutDraftIn,
    build_garmin_workout_payload,
    raw_garmin_to_builder_draft,
)


class GarminNotConnectedError(Exception):
    pass


DASHBOARD_CACHE_TTL_SEC = 300.0  # 5 minutes
_dashboard_cache: dict[int, tuple[float, dict[str, Any]]] = {}


def invalidate_dashboard_cache(user_id: int) -> None:
    _dashboard_cache.pop(user_id, None)


@dataclass
class GarminAuthResult:
    status: str  # connected | needs_mfa
    display_name: str | None = None
    mfa_method: str | None = None


def _sync_login_start(email: str, password: str) -> tuple[str, str, str | None]:
    """Run Garmin login synchronously in a worker thread.

    Returns:
      - ("needs_mfa", mfa_state_json, mfa_method)
      - ("connected", tokens_json, display_name)
    """
    api = Garmin(email=email, password=password, return_on_mfa=True)
    status, state = api.login()
    if status == "needs_mfa":
        mfa_method = state.get("method") if isinstance(state, dict) else None
        return "needs_mfa", json.dumps(state), mfa_method

    if not getattr(api, "display_name", None):
        api._load_profile_and_settings()
    tokens_json = api.client.dumps()
    display_name = api.get_full_name() or api.display_name
    return "connected", tokens_json, display_name


def _sync_login_mfa(mfa_state_json: str, mfa_code: str) -> tuple[str, str | None]:
    state = json.loads(mfa_state_json)
    clean_code = "".join(mfa_code.split())
    api = Garmin()
    api.resume_login(state, clean_code)
    tokens_json = api.client.dumps()
    display_name = api.get_full_name() or api.display_name
    return tokens_json, display_name


def _build_client_from_tokens(tokens_json: str) -> Garmin:
    api = Garmin()
    api.login(tokenstore=tokens_json)
    return api


async def get_connection(db: AsyncSession, user_id: int) -> GarminConnection | None:
    res = await db.execute(select(GarminConnection).where(GarminConnection.user_id == user_id))
    return res.scalar_one_or_none()


async def start_garmin_connect(
    db: AsyncSession,
    user_id: int,
    email: str,
    password: str,
) -> GarminAuthResult:
    conn = await get_connection(db, user_id)
    if conn is None:
        conn = GarminConnection(user_id=user_id, status="disconnected")
        db.add(conn)

    try:
        status, payload, extra = await asyncio.to_thread(_sync_login_start, email, password)
    except Exception as exc:
        conn.status = "error"
        conn.last_error = str(exc)
        await db.commit()
        raise

    if status == "needs_mfa":
        conn.status = "pending_mfa"
        conn.encrypted_mfa_state = encrypt_secret(payload)
        conn.mfa_method = extra
        conn.last_error = None
        await db.commit()
        return GarminAuthResult(status="needs_mfa", mfa_method=extra)

    conn.status = "connected"
    conn.encrypted_tokens = encrypt_secret(payload)
    conn.encrypted_mfa_state = None
    conn.mfa_method = None
    conn.garmin_display_name = extra
    conn.last_error = None
    conn.last_synced_at = utcnow()
    await db.commit()
    invalidate_dashboard_cache(user_id)
    return GarminAuthResult(status="connected", display_name=extra)


async def complete_garmin_mfa(
    db: AsyncSession,
    user_id: int,
    mfa_code: str,
) -> GarminAuthResult:
    conn = await get_connection(db, user_id)
    if conn is None or not conn.encrypted_mfa_state:
        raise ValueError("No pending Garmin MFA login found. Please start connecting again.")

    mfa_state_json = decrypt_secret(conn.encrypted_mfa_state)
    try:
        tokens_json, display_name = await asyncio.to_thread(_sync_login_mfa, mfa_state_json, mfa_code)
    except Exception as exc:
        conn.last_error = str(exc)
        await db.commit()
        raise

    conn.status = "connected"
    conn.encrypted_tokens = encrypt_secret(tokens_json)
    conn.encrypted_mfa_state = None
    conn.mfa_method = None
    conn.garmin_display_name = display_name
    conn.last_error = None
    conn.last_synced_at = utcnow()
    await db.commit()
    invalidate_dashboard_cache(user_id)
    return GarminAuthResult(status="connected", display_name=display_name)


async def disconnect_garmin(db: AsyncSession, user_id: int) -> None:
    conn = await get_connection(db, user_id)
    if conn is not None:
        conn.status = "disconnected"
        conn.encrypted_tokens = None
        conn.encrypted_mfa_state = None
        conn.mfa_method = None
        conn.garmin_display_name = None
        conn.last_error = None
        conn.cached_dashboard_json = None
        await db.commit()
    invalidate_dashboard_cache(user_id)


async def _run_with_garmin(
    db: AsyncSession,
    user_id: int,
    fn,
    *args,
) -> Any:
    conn = await get_connection(db, user_id)
    if conn is None or conn.status != "connected" or not conn.encrypted_tokens:
        raise GarminNotConnectedError("Garmin Connect is not linked for this account.")

    tokens_json = decrypt_secret(conn.encrypted_tokens)

    def _runner():
        api = _build_client_from_tokens(tokens_json)
        result = fn(api, *args)
        refreshed = api.client.dumps()
        return result, refreshed

    try:
        result, refreshed_tokens = await asyncio.to_thread(_runner)
    except Exception as exc:
        conn.last_error = str(exc)
        await db.commit()
        raise

    if refreshed_tokens and refreshed_tokens != tokens_json:
        conn.encrypted_tokens = encrypt_secret(refreshed_tokens)
    conn.last_error = None
    conn.last_synced_at = utcnow()
    await db.commit()
    return result


def _extract_activity_id(upload_resp: Any) -> int | None:
    if not isinstance(upload_resp, dict):
        return None
    detailed = upload_resp.get("detailedImportResult") or {}
    successes = detailed.get("successes") or []
    if successes and isinstance(successes[0], dict):
        internal_id = successes[0].get("internalId")
        if internal_id is not None:
            return int(internal_id)
    return None


def _normalize_cached_dashboard(raw: dict[str, Any] | None) -> dict[str, Any] | None:
    """Restore integer keys on personal_records after JSON round-trip."""
    if not isinstance(raw, dict):
        return None
    prs_raw = raw.get("personal_records")
    prs_norm: dict[int, dict[str, Any]] = {}
    if isinstance(prs_raw, dict):
        for k, v in prs_raw.items():
            try:
                if isinstance(v, dict):
                    prs_norm[int(k)] = v
            except (TypeError, ValueError):
                continue
    return {**raw, "personal_records": prs_norm}


def get_cached_garmin_dashboard(
    user_id: int,
    conn: GarminConnection | None,
) -> tuple[dict[str, Any] | None, bool]:
    """Return (cached_dashboard, is_fresh) without making any Garmin HTTP calls."""
    mem = _dashboard_cache.get(user_id)
    if mem is not None:
        is_fresh = (time.monotonic() - mem[0]) < DASHBOARD_CACHE_TTL_SEC
        return mem[1], is_fresh
    if conn is not None and conn.cached_dashboard_json:
        return _normalize_cached_dashboard(conn.cached_dashboard_json), False
    return None, False


async def fetch_garmin_dashboard(
    db: AsyncSession,
    user_id: int,
    force_refresh: bool = False,
) -> dict[str, Any]:
    if not force_refresh:
        cached = _dashboard_cache.get(user_id)
        if cached is not None and (time.monotonic() - cached[0]) < DASHBOARD_CACHE_TTL_SEC:
            return cached[1]

    def _work(api: Garmin) -> dict[str, Any]:
        today = date.today()
        year_start = f"{today.year}-01-01"
        today_str = today.isoformat()

        months_to_check = [(today.year, today.month)]
        if today.month == 12:
            months_to_check.append((today.year + 1, 1))
        else:
            months_to_check.append((today.year, today.month + 1))

        def _fetch_activities() -> tuple[int, list[dict[str, Any]]]:
            year_acts = api.get_activities_by_date(year_start, today_str) or []
            recent_acts = year_acts[:5] if year_acts else (api.get_activities(0, 5) or [])
            return len(year_acts), recent_acts

        def _fetch_month(y: int, m: int) -> list[dict[str, Any]]:
            try:
                cal = api.get_scheduled_workouts(y, m) or {}
                return list(cal.get("calendarItems") or [])
            except Exception:
                return []

        def _fetch_prs() -> dict[int, dict[str, Any]]:
            prs: dict[int, dict[str, Any]] = {}
            try:
                raw_prs = api.get_personal_record() or []
                for pr in raw_prs:
                    if not isinstance(pr, dict):
                        continue
                    type_id = pr.get("typeId")
                    val = pr.get("value")
                    if type_id is None or val is None:
                        continue
                    prs[int(type_id)] = {
                        "type_id": int(type_id),
                        "value": float(val),
                        "activity_id": pr.get("activityId"),
                        "activity_name": pr.get("activityName"),
                        "activity_type": pr.get("activityType"),
                        "date": pr.get("actStartDateTimeInGMTFormatted")
                        or pr.get("activityStartDateTimeLocalFormatted"),
                    }
            except Exception:
                pass
            return prs

        # Execute all 4 Garmin API calls concurrently (~3x faster than sequential!)
        with ThreadPoolExecutor(max_workers=4) as pool:
            fut_acts = pool.submit(_fetch_activities)
            fut_months = [pool.submit(_fetch_month, y, m) for y, m in months_to_check]
            fut_prs = pool.submit(_fetch_prs)

            year_count, recent = fut_acts.result()
            cal_batches = [f.result() for f in fut_months]
            personal_records = fut_prs.result()

        last_activity = recent[0] if recent else None

        upcoming_items: list[dict[str, Any]] = []
        seen_ids: set[Any] = set()
        for items in cal_batches:
            for item in items:
                item_id = item.get("id")
                if item_id in seen_ids:
                    continue
                seen_ids.add(item_id)
                item_date = item.get("date") or ""
                if item_date >= today_str and item.get("itemType") in ("workout", "event"):
                    upcoming_items.append(item)

        upcoming_items.sort(
            key=lambda x: (x.get("date") or "9999-99-99", 0 if x.get("itemType") == "workout" else 1)
        )
        next_workout = next((i for i in upcoming_items if i.get("itemType") == "workout"), None)
        if next_workout is None and upcoming_items:
            next_workout = upcoming_items[0]

        return {
            "year": today.year,
            "total_activities": year_count,
            "last_activity": _normalize_activity(last_activity) if last_activity else None,
            "recent_activities": [_normalize_activity(a) for a in recent],
            "next_scheduled": _normalize_calendar_item(next_workout) if next_workout else None,
            "upcoming_calendar": [_normalize_calendar_item(i) for i in upcoming_items[:10]],
            "personal_records": personal_records,
        }

    result = await _run_with_garmin(db, user_id, _work)
    _dashboard_cache[user_id] = (time.monotonic(), result)

    # Persist snapshot to SQLite so cold starts / Fly wakeups serve Garmin stats instantly
    conn = await get_connection(db, user_id)
    if conn is not None:
        conn.cached_dashboard_json = {
            **result,
            "personal_records": {str(k): v for k, v in (result.get("personal_records") or {}).items()},
        }
        await db.commit()

    return result


async def fetch_garmin_personal_records(
    db: AsyncSession,
    user_id: int,
    force_refresh: bool = False,
) -> dict[int, dict[str, Any]]:
    if not force_refresh:
        conn = await get_connection(db, user_id)
        cached, _is_fresh = get_cached_garmin_dashboard(user_id, conn)
        if cached is not None:
            prs = cached.get("personal_records")
            if isinstance(prs, dict):
                return prs
    try:
        data = await fetch_garmin_dashboard(db, user_id, force_refresh=force_refresh)
        return data.get("personal_records") or {}
    except GarminNotConnectedError:
        return {}


def _normalize_activity(act: dict[str, Any]) -> dict[str, Any]:
    return {
        "activity_id": act.get("activityId"),
        "name": act.get("activityName") or "Workout",
        "sport_type": (act.get("activityType") or {}).get("typeKey") or "other",
        "start_time_local": act.get("startTimeLocal"),
        "duration_sec": act.get("duration"),
        "distance_m": act.get("distance"),
        "calories": act.get("calories"),
        "average_hr": act.get("averageHR"),
        "total_reps": act.get("totalReps") or act.get("totalExerciseReps"),
        "total_sets": act.get("totalSets") or act.get("activeSets"),
    }


def _normalize_calendar_item(item: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": item.get("id"),
        "date": item.get("date"),
        "item_type": item.get("itemType"),
        "title": item.get("title") or "Scheduled Workout",
        "workout_id": item.get("workoutId"),
        "sport_type": item.get("sportTypeKey") or item.get("activityTypeKey") or "other",
        "url": item.get("url"),
    }


async def fetch_garmin_workouts(db: AsyncSession, user_id: int, limit: int = 100) -> list[dict[str, Any]]:
    def _work(api: Garmin) -> list[dict[str, Any]]:
        raw_list = (
            api.get_workouts(0, limit, my_workouts_only=True, include_atp=False) or []
        )
        return [
            {
                "garmin_workout_id": w.get("workoutId"),
                "name": w.get("workoutName") or "Garmin Workout",
                "description": w.get("description"),
                "sport_type": (w.get("sportType") or {}).get("sportTypeKey") or "other",
                "updated_date": w.get("updateDate") or w.get("updatedDate"),
                "training_plan_id": w.get("trainingPlanId"),
                "source": "garmin",
            }
            for w in raw_list
        ]

    return await _run_with_garmin(db, user_id, _work)


async def fetch_garmin_workout_detail(
    db: AsyncSession, user_id: int, garmin_workout_id: int
) -> dict[str, Any]:
    def _work(api: Garmin) -> dict[str, Any]:
        raw = api.get_workout_by_id(garmin_workout_id)
        parsed = parse_garmin_workout(raw)
        parsed["builder_draft"] = raw_garmin_to_builder_draft(raw)
        return parsed

    return await _run_with_garmin(db, user_id, _work)


async def fetch_garmin_workout_draft(
    db: AsyncSession, user_id: int, garmin_workout_id: int
) -> dict[str, Any]:
    def _work(api: Garmin) -> dict[str, Any]:
        raw = api.get_workout_by_id(garmin_workout_id)
        return raw_garmin_to_builder_draft(raw)

    return await _run_with_garmin(db, user_id, _work)


async def create_garmin_workout(
    db: AsyncSession, user_id: int, draft: GarminWorkoutDraftIn
) -> dict[str, Any]:
    payload = build_garmin_workout_payload(draft)

    def _work(api: Garmin) -> dict[str, Any]:
        created = api.upload_workout(payload) or {}
        if isinstance(created, dict) and created.get("workoutId"):
            parsed = parse_garmin_workout(created)
            parsed["builder_draft"] = raw_garmin_to_builder_draft(created)
            return parsed
        return {
            "garmin_workout_id": created.get("workoutId") if isinstance(created, dict) else None,
            "name": draft.name.strip(),
            "description": draft.description,
            "sport_type": draft.sport_type,
            "blocks": [],
        }

    return await _run_with_garmin(db, user_id, _work)


async def update_garmin_workout(
    db: AsyncSession, user_id: int, garmin_workout_id: int, draft: GarminWorkoutDraftIn
) -> dict[str, Any]:
    payload = build_garmin_workout_payload(draft)

    def _work(api: Garmin) -> dict[str, Any]:
        updated = api.update_workout(garmin_workout_id, payload) or {}
        if isinstance(updated, dict) and updated.get("workoutId"):
            parsed = parse_garmin_workout(updated)
            parsed["builder_draft"] = raw_garmin_to_builder_draft(updated)
            return parsed
        # Fallback: re-fetch to return canonical state
        raw = api.get_workout_by_id(garmin_workout_id)
        parsed = parse_garmin_workout(raw)
        parsed["builder_draft"] = raw_garmin_to_builder_draft(raw)
        return parsed

    return await _run_with_garmin(db, user_id, _work)


async def delete_garmin_workout(
    db: AsyncSession, user_id: int, garmin_workout_id: int
) -> None:
    def _work(api: Garmin) -> None:
        api.delete_workout(garmin_workout_id)

    await _run_with_garmin(db, user_id, _work)


async def fetch_garmin_calendar(
    db: AsyncSession, user_id: int, year: int, month: int
) -> list[dict[str, Any]]:
    def _work(api: Garmin) -> list[dict[str, Any]]:
        cal = api.get_scheduled_workouts(year, month) or {}
        items = [_normalize_calendar_item(i) for i in (cal.get("calendarItems") or [])]
        items.sort(key=lambda x: x.get("date") or "")
        return items

    return await _run_with_garmin(db, user_id, _work)


async def fetch_garmin_strength_history(
    db: AsyncSession,
    user_id: int,
    existing_activity_ids: set[int],
    limit: int = 40,
) -> list[dict[str, Any]]:
    """Fetch recent Garmin strength_training activities & their exercise sets not already imported."""

    def _work(api: Garmin) -> list[dict[str, Any]]:
        activities = api.get_activities(0, 150) or []
        strength_acts = [
            a
            for a in activities
            if (a.get("activityType") or {}).get("typeKey") == "strength_training"
            and a.get("activityId") is not None
            and int(a["activityId"]) not in existing_activity_ids
        ][:limit]

        results: list[dict[str, Any]] = []
        for act in strength_acts:
            aid = int(act["activityId"])
            try:
                sets_payload = api.get_activity_exercise_sets(str(aid)) or {}
            except Exception:
                continue

            raw_sets = sets_payload.get("exerciseSets") or []
            parsed_sets: list[dict[str, Any]] = []
            for idx, s in enumerate(raw_sets):
                if s.get("setType") != "ACTIVE":
                    continue
                exercises = s.get("exercises") or []
                ex = exercises[0] if exercises else {}
                cat = (ex.get("category") or "UNKNOWN").strip().upper()
                ex_name = (ex.get("name") or "").strip().upper()
                if cat == "UNKNOWN" and not ex_name:
                    continue

                raw_weight = s.get("weight")
                # Garmin Connect exerciseSets API returns weight in grams (e.g. 80000.0 = 80.0 kg)
                weight_kg = round(float(raw_weight) / 1000.0, 2) if raw_weight and float(raw_weight) > 0 else 0.0
                reps = int(s["repetitionCount"]) if s.get("repetitionCount") is not None else 0
                duration_sec = int(round(float(s.get("duration") or 40)))

                parsed_sets.append(
                    {
                        "order_index": idx,
                        "garmin_category": cat,
                        "garmin_exercise_name": ex_name,
                        "reps": reps,
                        "weight_kg": weight_kg,
                        "duration_sec": max(5, duration_sec),
                    }
                )

            if not parsed_sets:
                continue

            results.append(
                {
                    "activity_id": aid,
                    "name": act.get("activityName") or "Strength Training",
                    "start_time_gmt": act.get("startTimeGMT"),
                    "start_time_local": act.get("startTimeLocal"),
                    "duration_sec": int(round(float(act.get("duration") or 0))),
                    "sets": parsed_sets,
                }
            )

        return results

    return await _run_with_garmin(db, user_id, _work)


async def upload_session_to_garmin(
    db: AsyncSession,
    user_id: int,
    title: str,
    started_at: datetime,
    finished_at: datetime | None,
    sets: list[FitSetInput],
    sport_type: str = "strength_training",
    override_total_distance_m: float | None = None,
    override_total_duration_sec: int | None = None,
) -> int:
    """Build a .FIT file, upload to Garmin Connect, rename it, and return the Garmin activityId."""

    def _work(api: Garmin) -> int:
        with tempfile.TemporaryDirectory(prefix="okter_fit_") as tmpdir:
            fit_path = Path(tmpdir) / "workout.fit"
            build_strength_fit_file(
                sets,
                started_at=started_at,
                output_path=fit_path,
                finished_at=finished_at,
                sport_type=sport_type,
                override_total_distance_m=override_total_distance_m,
                override_total_duration_sec=override_total_duration_sec,
            )
            resp = api.upload_activity(str(fit_path))

        activity_id = _extract_activity_id(resp)
        if activity_id is None:
            # Garmin sometimes processes asynchronously; poll recent activities briefly
            for _ in range(4):
                time.sleep(2)
                recent = api.get_activities(0, 3) or []
                if recent and recent[0].get("activityId") is not None:
                    activity_id = int(recent[0]["activityId"])
                    break

        if activity_id is None:
            raise RuntimeError(f"Garmin upload completed but activityId could not be resolved: {resp}")

        if title:
            try:
                api.set_activity_name(str(activity_id), title)
            except Exception:
                # Non-fatal: the workout is already uploaded
                pass

        return activity_id

    activity_id = await _run_with_garmin(db, user_id, _work)
    invalidate_dashboard_cache(user_id)
    return activity_id


def _extract_schedule_id(resp: Any) -> int | None:
    if isinstance(resp, dict):
        for key in ("workoutScheduleId", "id", "scheduleId"):
            val = resp.get(key)
            if val is not None:
                try:
                    return int(val)
                except (TypeError, ValueError):
                    pass
    return None


async def schedule_garmin_workout(
    db: AsyncSession,
    user_id: int,
    garmin_workout_id: int,
    schedule_date: str,
) -> Any:
    """Schedule an existing Garmin workout on Garmin Connect's calendar for YYYY-MM-DD."""

    def _work(api: Garmin) -> Any:
        return api.schedule_workout(garmin_workout_id, schedule_date)

    res = await _run_with_garmin(db, user_id, _work)
    invalidate_dashboard_cache(user_id)
    return res


async def schedule_garmin_workout_dates(
    db: AsyncSession,
    user_id: int,
    items: list[tuple[int, str]],
) -> dict[tuple[int, str], int | None]:
    """Batch-schedule multiple (garmin_workout_id, YYYY-MM-DD) pairs in one Garmin client session."""
    if not items:
        return {}

    def _work(api: Garmin) -> dict[tuple[int, str], int | None]:
        results: dict[tuple[int, str], int | None] = {}
        for wid, dt_str in items:
            resp = api.schedule_workout(wid, dt_str)
            results[(wid, dt_str)] = _extract_schedule_id(resp)
        return results

    res = await _run_with_garmin(db, user_id, _work)
    invalidate_dashboard_cache(user_id)
    return res


async def _prune_cached_dashboard_calendar(
    db: AsyncSession,
    user_id: int,
    removed_ids: set[int],
    removed_pairs: set[tuple[int, str]],
) -> None:
    """Remove unscheduled items from the persisted SQLite dashboard snapshot immediately."""
    if not removed_ids and not removed_pairs:
        return
    conn = await get_connection(db, user_id)
    if conn is None or not isinstance(conn.cached_dashboard_json, dict):
        return
    snap = dict(conn.cached_dashboard_json)
    upcoming = snap.get("upcoming_calendar")
    if isinstance(upcoming, list):
        filtered = [
            item
            for item in upcoming
            if not (
                (item.get("id") is not None and int(item["id"]) in removed_ids)
                or (
                    item.get("workout_id") is not None
                    and (int(item["workout_id"]), str(item.get("date") or "")) in removed_pairs
                )
            )
        ]
        snap["upcoming_calendar"] = filtered
        next_w = next((i for i in filtered if i.get("item_type") == "workout"), None)
        snap["next_scheduled"] = next_w or (filtered[0] if filtered else None)
        conn.cached_dashboard_json = snap
        await db.commit()


async def unschedule_garmin_workouts(
    db: AsyncSession,
    user_id: int,
    schedule_ids: list[int],
    fallback_matches: list[tuple[int, str]] | None = None,
) -> int:
    """Unschedule Garmin calendar entries by workoutScheduleId and/or (workout_id, YYYY-MM-DD) lookup.

    If `fallback_matches` is supplied, fetches the relevant calendar months from Garmin Connect
    to resolve `workoutScheduleId`s for entries whose IDs were not stored locally (e.g. rules
    created before ID tracking or when Garmin returned no ID on schedule creation).
    """
    clean_ids: list[int] = list(dict.fromkeys(int(sid) for sid in schedule_ids if sid))
    match_set: set[tuple[int, str]] = {
        (int(wid), str(dt_str)) for wid, dt_str in (fallback_matches or []) if wid and dt_str
    }
    if not clean_ids and not match_set:
        return 0

    def _work(api: Garmin) -> tuple[int, set[int]]:
        resolved_ids = list(clean_ids)
        seen_ids = set(resolved_ids)

        if match_set:
            months: set[tuple[int, int]] = set()
            for _wid, dt_str in match_set:
                try:
                    y_str, m_str, _ = dt_str.split("-")
                    months.add((int(y_str), int(m_str)))
                except ValueError:
                    continue

            for y, m in sorted(months):
                try:
                    cal = api.get_scheduled_workouts(y, m) or {}
                    for item in cal.get("calendarItems") or []:
                        if item.get("itemType") != "workout":
                            continue
                        item_wid = item.get("workoutId")
                        item_date = item.get("date")
                        item_id = item.get("id")
                        if item_wid is None or not item_date or item_id is None:
                            continue
                        if (int(item_wid), str(item_date)) in match_set:
                            sid = int(item_id)
                            if sid not in seen_ids:
                                seen_ids.add(sid)
                                resolved_ids.append(sid)
                except Exception:
                    continue

        removed = 0
        removed_set: set[int] = set()
        for sid in resolved_ids:
            try:
                api.unschedule_workout(sid)
                removed += 1
                removed_set.add(sid)
            except Exception:
                # Ignore already-deleted / past items on Garmin
                continue
        return removed, removed_set

    removed, removed_set = await _run_with_garmin(db, user_id, _work)
    invalidate_dashboard_cache(user_id)
    await _prune_cached_dashboard_calendar(db, user_id, removed_set, match_set)
    return removed
