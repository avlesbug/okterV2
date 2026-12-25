"""Async SQLAlchemy engine and session management."""

from __future__ import annotations

from collections.abc import AsyncGenerator

from sqlalchemy import event, inspect, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase

from app.config import get_settings


class Base(DeclarativeBase):
    pass


_engine = None
_session_factory = None


def get_engine():
    global _engine
    if _engine is None:
        settings = get_settings()
        is_sqlite = settings.async_database_url.startswith("sqlite")
        connect_args = {"check_same_thread": False, "timeout": 15} if is_sqlite else {}
        _engine = create_async_engine(
            settings.async_database_url,
            echo=False,
            pool_pre_ping=True,
            connect_args=connect_args,
        )
        if is_sqlite:
            @event.listens_for(_engine.sync_engine, "connect")
            def _set_sqlite_pragmas(dbapi_connection, _connection_record):
                cursor = dbapi_connection.cursor()
                cursor.execute("PRAGMA journal_mode=WAL")
                cursor.execute("PRAGMA synchronous=NORMAL")
                cursor.execute("PRAGMA busy_timeout=5000")
                cursor.execute("PRAGMA foreign_keys=ON")
                cursor.close()
    return _engine


def get_session_factory() -> async_sessionmaker[AsyncSession]:
    global _session_factory
    if _session_factory is None:
        _session_factory = async_sessionmaker(
            bind=get_engine(),
            class_=AsyncSession,
            expire_on_commit=False,
        )
    return _session_factory


def reset_engine() -> None:
    """Reset cached engine/session factory (useful in tests)."""
    global _engine, _session_factory
    _engine = None
    _session_factory = None


def _apply_lightweight_migrations(sync_conn) -> None:
    insp = inspect(sync_conn)
    if insp.has_table("users"):
        cols = {c["name"] for c in insp.get_columns("users")}
        if "yearly_workout_goal" not in cols:
            sync_conn.execute(text("ALTER TABLE users ADD COLUMN yearly_workout_goal INTEGER"))

    if insp.has_table("garmin_connections"):
        cols = {c["name"] for c in insp.get_columns("garmin_connections")}
        if "cached_dashboard_json" not in cols:
            sync_conn.execute(text("ALTER TABLE garmin_connections ADD COLUMN cached_dashboard_json JSON"))

    if insp.has_table("progression_rules"):
        cols = {c["name"] for c in insp.get_columns("progression_rules")}
        if "weight_tiers_json" not in cols:
            sync_conn.execute(text("ALTER TABLE progression_rules ADD COLUMN weight_tiers_json JSON"))

    if insp.has_table("workout_sessions"):
        cols = {c["name"] for c in insp.get_columns("workout_sessions")}
        if "sport_type" not in cols:
            sync_conn.execute(
                text("ALTER TABLE workout_sessions ADD COLUMN sport_type VARCHAR(64) NOT NULL DEFAULT 'strength_training'")
            )

    if insp.has_table("workout_schedules"):
        cols = {c["name"] for c in insp.get_columns("workout_schedules")}
        if "sync_to_garmin" not in cols:
            sync_conn.execute(
                text("ALTER TABLE workout_schedules ADD COLUMN sync_to_garmin BOOLEAN NOT NULL DEFAULT 0")
            )
        if "garmin_synced_dates_json" not in cols:
            sync_conn.execute(text("ALTER TABLE workout_schedules ADD COLUMN garmin_synced_dates_json JSON"))

    if insp.has_table("personal_goals"):
        cols = {c["name"] for c in insp.get_columns("personal_goals")}
        if "target_reps" not in cols:
            sync_conn.execute(text("ALTER TABLE personal_goals ADD COLUMN target_reps INTEGER"))
        if "sort_order" not in cols:
            sync_conn.execute(text("ALTER TABLE personal_goals ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0"))

    if insp.has_table("session_sets"):
        cols = {c["name"] for c in insp.get_columns("session_sets")}
        if "target_type" not in cols:
            sync_conn.execute(
                text("ALTER TABLE session_sets ADD COLUMN target_type VARCHAR(24) NOT NULL DEFAULT 'reps'")
            )
        if "target_duration_sec" not in cols:
            sync_conn.execute(text("ALTER TABLE session_sets ADD COLUMN target_duration_sec INTEGER"))
        if "target_distance_m" not in cols:
            sync_conn.execute(text("ALTER TABLE session_sets ADD COLUMN target_distance_m FLOAT"))
        if "target_summary" not in cols:
            sync_conn.execute(text("ALTER TABLE session_sets ADD COLUMN target_summary VARCHAR(160)"))


async def init_db() -> None:
    import app.db.models  # noqa: F401

    engine = get_engine()
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        await conn.run_sync(_apply_lightweight_migrations)


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    factory = get_session_factory()
    async with factory() as session:
        yield session
