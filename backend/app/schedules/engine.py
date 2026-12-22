"""Recurrence expansion for single-date, weekly, every-X-days, and monthly workout schedules."""

from __future__ import annotations

import calendar
from datetime import date, timedelta
from typing import Any

from app.db.models import WorkoutSchedule

WEEKDAY_SHORT = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]


def _parse_iso_date(raw: str) -> date:
    return date.fromisoformat(raw[:10])


def describe_recurrence(sched: WorkoutSchedule) -> str:
    rtype = sched.recurrence_type
    if rtype == "once":
        return f"Once on {sched.start_date}"
    if rtype == "weekly":
        days = sorted({int(d) for d in (sched.weekdays_json or []) if 0 <= int(d) <= 6})
        if not days:
            days = [_parse_iso_date(sched.start_date).weekday()]
        labels = ", ".join(WEEKDAY_SHORT[d] for d in days)
        return f"Weekly · {labels}"
    if rtype == "every_x_days":
        n = max(1, int(sched.interval_days or 1))
        return "Every day" if n == 1 else f"Every {n} days"
    if rtype == "monthly":
        dom = int(sched.day_of_month or _parse_iso_date(sched.start_date).day)
        return f"Monthly · Day {dom}"
    return rtype


def expand_schedule_occurrences(
    sched: WorkoutSchedule,
    range_start: date,
    range_end: date,
) -> list[date]:
    """Return sorted dates within [range_start, range_end] where this schedule occurs."""
    if not sched.active or range_end < range_start:
        return []

    start = _parse_iso_date(sched.start_date)
    end = _parse_iso_date(sched.end_date) if sched.end_date else None

    eff_start = max(start, range_start)
    eff_end = min(end, range_end) if end is not None else range_end
    if eff_end < eff_start:
        return []

    rtype = sched.recurrence_type

    if rtype == "once":
        return [start] if eff_start <= start <= eff_end else []

    if rtype == "weekly":
        days = {int(d) for d in (sched.weekdays_json or []) if 0 <= int(d) <= 6}
        if not days:
            days = {start.weekday()}
        out: list[date] = []
        cur = eff_start
        while cur <= eff_end:
            if cur.weekday() in days:
                out.append(cur)
            cur += timedelta(days=1)
        return out

    if rtype == "every_x_days":
        step = max(1, int(sched.interval_days or 1))
        delta = (eff_start - start).days
        remainder = delta % step
        first = eff_start if remainder == 0 else eff_start + timedelta(days=step - remainder)
        out = []
        cur = first
        while cur <= eff_end:
            out.append(cur)
            cur += timedelta(days=step)
        return out

    if rtype == "monthly":
        target_dom = max(1, min(31, int(sched.day_of_month or start.day)))
        out = []
        y, m = eff_start.year, eff_start.month
        while (y, m) <= (eff_end.year, eff_end.month):
            last_day = calendar.monthrange(y, m)[1]
            candidate = date(y, m, min(target_dom, last_day))
            if eff_start <= candidate <= eff_end:
                out.append(candidate)
            if m == 12:
                y += 1
                m = 1
            else:
                m += 1
        return out

    return []


def expand_schedules_to_calendar_items(
    schedules: list[WorkoutSchedule],
    range_start: date,
    range_end: date,
) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    for sched in schedules:
        rec_label = describe_recurrence(sched)
        for d in expand_schedule_occurrences(sched, range_start, range_end):
            items.append(
                {
                    "id": f"sched-{sched.id}-{d.isoformat()}",
                    "schedule_id": sched.id,
                    "source": "okter",
                    "date": d.isoformat(),
                    "item_type": "workout",
                    "title": sched.title,
                    "workout_id": sched.garmin_workout_id,
                    "template_id": sched.template_id,
                    "sport_type": sched.sport_type,
                    "recurrence_type": sched.recurrence_type,
                    "recurrence_label": rec_label,
                    "url": None,
                }
            )
    items.sort(key=lambda x: (x["date"], x["title"]))
    return items
