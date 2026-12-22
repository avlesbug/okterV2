"""Garmin FIT exercise category & subtype registry derived from fit-tool profile."""

from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache

from fit_tool.profile import profile_type as pt


@dataclass(frozen=True)
class ExerciseItem:
    category: str
    exercise_name: str
    display_name: str
    category_id: int
    subtype_id: int | None


def _pascal_from_upper_snake(name: str) -> str:
    return "".join(part.capitalize() for part in name.split("_") if part)


def format_exercise_label(category: str, exercise_name: str) -> str:
    raw = exercise_name.strip() if exercise_name and exercise_name.strip() else category.strip()
    if not raw or raw == "UNKNOWN":
        return "Custom Exercise"
    return raw.replace("_", " ").title()


@lru_cache
def _category_subtype_enums() -> dict[str, type]:
    mapping: dict[str, type] = {}
    for cat in pt.ExerciseCategory:
        enum_name = f"{_pascal_from_upper_snake(cat.name)}ExerciseName"
        enum_cls = getattr(pt, enum_name, None)
        if enum_cls is not None:
            mapping[cat.name] = enum_cls
    return mapping


@lru_cache
def get_exercise_catalog() -> list[ExerciseItem]:
    items: list[ExerciseItem] = []
    subtype_map = _category_subtype_enums()

    for cat in pt.ExerciseCategory:
        if cat.name == "UNKNOWN":
            continue
        # Category-only fallback entry (e.g., LATERAL_RAISE with empty exerciseName)
        items.append(
            ExerciseItem(
                category=cat.name,
                exercise_name="",
                display_name=format_exercise_label(cat.name, ""),
                category_id=cat.value,
                subtype_id=None,
            )
        )
        enum_cls = subtype_map.get(cat.name)
        if enum_cls is not None:
            for ex in enum_cls:
                items.append(
                    ExerciseItem(
                        category=cat.name,
                        exercise_name=ex.name,
                        display_name=format_exercise_label(cat.name, ex.name),
                        category_id=cat.value,
                        subtype_id=ex.value,
                    )
                )
    return items


def resolve_fit_exercise_ids(category: str, exercise_name: str) -> tuple[int, int | None]:
    """Resolve Garmin category/exercise strings to FIT integer IDs."""
    cat_key = (category or "").strip().upper()
    ex_key = (exercise_name or "").strip().upper()

    cat_enum = getattr(pt.ExerciseCategory, cat_key, None)
    if cat_enum is None:
        return pt.ExerciseCategory.UNKNOWN.value, None

    if not ex_key:
        return cat_enum.value, None

    subtype_enum = _category_subtype_enums().get(cat_enum.name)
    if subtype_enum is None:
        return cat_enum.value, None

    ex_member = getattr(subtype_enum, ex_key, None)
    if ex_member is not None:
        return cat_enum.value, ex_member.value

    return cat_enum.value, None


def search_exercises(query: str = "", category: str = "", limit: int = 40) -> list[ExerciseItem]:
    catalog = get_exercise_catalog()
    q = query.strip().lower()
    cat_filter = category.strip().upper()

    results: list[ExerciseItem] = []
    for item in catalog:
        if cat_filter and item.category != cat_filter:
            continue
        if q:
            haystack = f"{item.display_name} {item.category} {item.exercise_name}".lower()
            if q not in haystack:
                continue
        results.append(item)
        if len(results) >= limit:
            break
    return results
