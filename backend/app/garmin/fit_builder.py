"""Encode completed strength or running/treadmill/cardio sessions into Garmin .FIT binaries."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Iterable

from fit_tool.fit_file_builder import FitFileBuilder
from fit_tool.profile.messages.activity_message import ActivityMessage
from fit_tool.profile.messages.event_message import EventMessage
from fit_tool.profile.messages.file_id_message import FileIdMessage
from fit_tool.profile.messages.lap_message import LapMessage
from fit_tool.profile.messages.record_message import RecordMessage
from fit_tool.profile.messages.session_message import SessionMessage
from fit_tool.profile.messages.set_message import SetMessage
from fit_tool.profile.profile_type import (
    Activity,
    Event,
    EventType,
    FileType,
    FitBaseUnit,
    Intensity,
    Manufacturer,
    SessionTrigger,
    SetType,
    Sport,
    SubSport,
)

from app.garmin.exercises import resolve_fit_exercise_ids

FIT_EPOCH_OFFSET_SEC = 631065600  # 1989-12-31T00:00:00Z


@dataclass(frozen=True)
class FitSetInput:
    garmin_category: str
    garmin_exercise_name: str
    reps: int
    weight_kg: float | None
    duration_sec: int = 40
    rest_sec: int = 90
    distance_m: float | None = None
    set_type: str = "working"  # warmup | working | rest | cooldown


def _resolve_fit_sport(sport_type: str) -> tuple[Sport, SubSport]:
    key = (sport_type or "strength_training").strip().lower()
    if key == "treadmill_running":
        return Sport.RUNNING, SubSport.TREADMILL
    if key == "running":
        return Sport.RUNNING, SubSport.GENERIC
    if key == "cycling":
        return Sport.CYCLING, SubSport.GENERIC
    if key == "swimming":
        return Sport.SWIMMING, SubSport.GENERIC
    if key in ("cardio_training", "cardio"):
        return Sport.TRAINING, SubSport.CARDIO_TRAINING
    if key == "rowing":
        return Sport.ROWING, SubSport.INDOOR_ROWING
    return Sport.TRAINING, SubSport.STRENGTH_TRAINING


def _resolve_intensity(set_type: str) -> Intensity:
    mapping = {
        "warmup": Intensity.WARMUP,
        "cooldown": Intensity.COOLDOWN,
        "rest": Intensity.REST,
        "recovery": Intensity.RECOVERY,
    }
    return mapping.get((set_type or "working").lower(), Intensity.INTERVAL)


def _to_unix_ms(dt: datetime) -> int:
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return int(dt.timestamp() * 1000)


def _to_fit_local_timestamp(dt: datetime) -> int:
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    local_dt = dt.astimezone()
    utc_offset_sec = int(local_dt.utcoffset().total_seconds()) if local_dt.utcoffset() else 0
    return int(dt.timestamp()) - FIT_EPOCH_OFFSET_SEC + utc_offset_sec


def _build_cardio_segments(
    set_list: list[FitSetInput],
    override_total_distance_m: float | None,
    override_total_duration_sec: int | None,
) -> list[dict[str, float | int | Intensity]]:
    """Expand cardio steps + recoveries into timed/distanced segments, applying optional treadmill calibration."""
    segments: list[dict[str, float | int | Intensity]] = []
    for item in set_list:
        dur = max(1, int(item.duration_sec or 60))
        dist = float(item.distance_m or 0.0) if item.distance_m and item.distance_m > 0 else 0.0
        segments.append(
            {
                "duration_sec": dur,
                "distance_m": dist,
                "intensity": _resolve_intensity(item.set_type),
                "is_rest": item.set_type in ("rest", "recovery"),
            }
        )
        rest_sec = int(item.rest_sec or 0)
        if rest_sec > 0:
            segments.append(
                {
                    "duration_sec": rest_sec,
                    "distance_m": 0.0,
                    "intensity": Intensity.RECOVERY,
                    "is_rest": True,
                }
            )

    # Scale durations proportionally if user entered exact treadmill total time
    if override_total_duration_sec and override_total_duration_sec > 0 and segments:
        raw_total_dur = sum(int(s["duration_sec"]) for s in segments)
        if raw_total_dur > 0:
            scale = override_total_duration_sec / raw_total_dur
            allocated = 0
            for idx, seg in enumerate(segments):
                if idx == len(segments) - 1:
                    seg["duration_sec"] = max(1, override_total_duration_sec - allocated)
                else:
                    scaled = max(1, int(round(int(seg["duration_sec"]) * scale)))
                    seg["duration_sec"] = scaled
                    allocated += scaled

    # Scale or distribute distances if user entered exact treadmill total distance (km -> m)
    if override_total_distance_m is not None and override_total_distance_m > 0 and segments:
        raw_total_dist = sum(float(s["distance_m"]) for s in segments)
        if raw_total_dist > 0:
            scale = override_total_distance_m / raw_total_dist
            for seg in segments:
                seg["distance_m"] = round(float(seg["distance_m"]) * scale, 2)
        else:
            # Distribute proportionally by active duration (or all duration if everything is rest)
            active_segs = [s for s in segments if not s["is_rest"]] or segments
            active_dur = sum(int(s["duration_sec"]) for s in active_segs)
            for seg in active_segs:
                seg["distance_m"] = round(override_total_distance_m * (int(seg["duration_sec"]) / active_dur), 2)

    return segments


def build_strength_fit_file(
    sets: Iterable[FitSetInput],
    started_at: datetime,
    output_path: Path,
    finished_at: datetime | None = None,
    sport_type: str = "strength_training",
    override_total_distance_m: float | None = None,
    override_total_duration_sec: int | None = None,
) -> Path:
    """Build a strength or running/treadmill/cardio .FIT activity file on disk and return its path."""
    set_list = list(sets)
    if not set_list:
        raise ValueError("Cannot build a .FIT file without at least one completed set.")

    is_strength = sport_type == "strength_training"
    fit_sport, fit_sub_sport = _resolve_fit_sport(sport_type)

    start_utc = started_at.astimezone(timezone.utc) if started_at.tzinfo else started_at.replace(tzinfo=timezone.utc)
    start_utc = start_utc.replace(microsecond=0)

    builder = FitFileBuilder(auto_define=True, min_string_size=50)

    # 1. File ID
    file_id = FileIdMessage()
    file_id.type = FileType.ACTIVITY
    file_id.manufacturer = Manufacturer.DEVELOPMENT.value
    file_id.product = 1
    file_id.serial_number = int(start_utc.timestamp()) % 2_000_000_000
    file_id.time_created = _to_unix_ms(start_utc)
    builder.add(file_id)

    # 2. Timer start
    start_event = EventMessage()
    start_event.timestamp = _to_unix_ms(start_utc)
    start_event.event = Event.TIMER
    start_event.event_type = EventType.START
    builder.add(start_event)

    cursor = start_utc
    total_reps = 0
    total_distance_m = 0.0
    max_speed_mps = 0.0
    lap_count = 0

    if is_strength:
        msg_index = 0
        for idx, item in enumerate(set_list):
            dur_sec = max(5, int(item.duration_sec or 40))
            set_start = cursor
            set_end = cursor + timedelta(seconds=dur_sec)

            cat_id, subtype_id = resolve_fit_exercise_ids(item.garmin_category, item.garmin_exercise_name)

            active = SetMessage()
            active.message_index = msg_index
            active.set_type = SetType.ACTIVE.value
            active.start_time = _to_unix_ms(set_start)
            active.timestamp = _to_unix_ms(set_end)
            active.duration = float(dur_sec)
            active.repetitions = max(0, int(item.reps))
            if item.weight_kg is not None and item.weight_kg > 0:
                active.weight = float(item.weight_kg)
                active.weight_display_unit = FitBaseUnit.KILOGRAM.value
            active.category = [cat_id]
            if subtype_id is not None:
                active.category_subtype = [subtype_id]
            builder.add(active)

            msg_index += 1
            total_reps += max(0, int(item.reps))
            cursor = set_end

            is_last = idx == len(set_list) - 1
            rest_sec = int(item.rest_sec or 0)
            if not is_last and rest_sec > 0:
                rest_start = cursor
                rest_end = cursor + timedelta(seconds=rest_sec)

                rest = SetMessage()
                rest.message_index = msg_index
                rest.set_type = SetType.REST.value
                rest.start_time = _to_unix_ms(rest_start)
                rest.timestamp = _to_unix_ms(rest_end)
                rest.duration = float(rest_sec)
                builder.add(rest)

                msg_index += 1
                cursor = rest_end

        end_utc = cursor
        if finished_at is not None:
            fin_utc = (
                finished_at.astimezone(timezone.utc)
                if finished_at.tzinfo
                else finished_at.replace(tzinfo=timezone.utc)
            ).replace(microsecond=0)
            if fin_utc > end_utc:
                end_utc = fin_utc
    else:
        # Running / Treadmill / Cardio: emit RecordMessages (for Garmin pace chart) + LapMessages (for splits)
        segments = _build_cardio_segments(set_list, override_total_distance_m, override_total_duration_sec)
        cumulative_dist = 0.0

        for seg in segments:
            seg_dur = max(1, int(seg["duration_sec"]))
            seg_dist = float(seg["distance_m"])
            seg_speed = seg_dist / seg_dur if seg_dist > 0 else 0.0
            if seg_speed > max_speed_mps:
                max_speed_mps = seg_speed

            seg_start = cursor
            seg_end = cursor + timedelta(seconds=seg_dur)

            # Emit record samples every ~5 seconds so Garmin Connect renders a crisp interval pace graph
            step_interval = 5
            elapsed_in_seg = 0
            while elapsed_in_seg < seg_dur:
                rec_time = seg_start + timedelta(seconds=elapsed_in_seg)
                rec_dist = cumulative_dist + seg_speed * elapsed_in_seg
                rec = RecordMessage()
                rec.timestamp = _to_unix_ms(rec_time)
                rec.distance = round(rec_dist, 2)
                rec.enhanced_speed = round(seg_speed, 3)
                builder.add(rec)
                elapsed_in_seg += step_interval

            cumulative_dist += seg_dist
            # Final record at exact segment end
            end_rec = RecordMessage()
            end_rec.timestamp = _to_unix_ms(seg_end)
            end_rec.distance = round(cumulative_dist, 2)
            end_rec.enhanced_speed = round(seg_speed, 3)
            builder.add(end_rec)

            lap_msg = LapMessage()
            lap_msg.message_index = lap_count
            lap_msg.start_time = _to_unix_ms(seg_start)
            lap_msg.timestamp = _to_unix_ms(seg_end)
            lap_msg.event = Event.LAP
            lap_msg.event_type = EventType.STOP
            lap_msg.sport = fit_sport
            lap_msg.sub_sport = fit_sub_sport
            lap_msg.intensity = seg["intensity"]
            lap_msg.total_elapsed_time = float(seg_dur)
            lap_msg.total_timer_time = float(seg_dur)
            if seg_dist > 0:
                lap_msg.total_distance = round(seg_dist, 2)
                lap_msg.enhanced_avg_speed = round(seg_speed, 3)
                lap_msg.enhanced_max_speed = round(seg_speed, 3)
            builder.add(lap_msg)

            lap_count += 1
            cursor = seg_end

        total_distance_m = round(cumulative_dist, 2)
        end_utc = cursor

    total_duration_sec = max(1.0, float((end_utc - start_utc).total_seconds()))

    # 4. Timer stop
    stop_event = EventMessage()
    stop_event.timestamp = _to_unix_ms(end_utc)
    stop_event.event = Event.TIMER
    stop_event.event_type = EventType.STOP_ALL
    builder.add(stop_event)

    # 5. Summary Lap (strength only; cardio already emitted per-interval laps)
    if is_strength:
        lap = LapMessage()
        lap.message_index = 0
        lap.timestamp = _to_unix_ms(end_utc)
        lap.start_time = _to_unix_ms(start_utc)
        lap.event = Event.LAP
        lap.event_type = EventType.STOP
        lap.sport = fit_sport
        lap.sub_sport = fit_sub_sport
        lap.total_elapsed_time = total_duration_sec
        lap.total_timer_time = total_duration_sec
        lap.total_cycles = total_reps
        builder.add(lap)
        lap_count = 1

    # 6. Session
    session = SessionMessage()
    session.message_index = 0
    session.timestamp = _to_unix_ms(end_utc)
    session.start_time = _to_unix_ms(start_utc)
    session.event = Event.SESSION
    session.event_type = EventType.STOP
    session.sport = fit_sport
    session.sub_sport = fit_sub_sport
    session.total_elapsed_time = total_duration_sec
    session.total_timer_time = total_duration_sec
    session.first_lap_index = 0
    session.num_laps = max(1, lap_count)
    session.trigger = SessionTrigger.ACTIVITY_END
    if is_strength:
        session.total_cycles = total_reps
    elif total_distance_m > 0:
        avg_speed = total_distance_m / total_duration_sec
        session.total_distance = total_distance_m
        session.enhanced_avg_speed = round(avg_speed, 3)
        session.enhanced_max_speed = round(max(max_speed_mps, avg_speed), 3)
    builder.add(session)

    # 7. Activity
    activity = ActivityMessage()
    activity.timestamp = _to_unix_ms(end_utc)
    activity.local_timestamp = _to_fit_local_timestamp(end_utc)
    activity.total_timer_time = total_duration_sec
    activity.num_sessions = 1
    activity.type = Activity.MANUAL
    activity.event = Event.ACTIVITY
    activity.event_type = EventType.STOP
    builder.add(activity)

    fit_file = builder.build()
    fit_file.to_file(str(output_path))
    return output_path
