"""Database models for okterV2."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.session import Base


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    email: Mapped[str] = mapped_column(String(255), unique=True, index=True, nullable=False)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    display_name: Mapped[str] = mapped_column(String(120), nullable=False)
    is_admin: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    yearly_workout_goal: Mapped[int | None] = mapped_column(Integer, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    garmin_connection: Mapped[GarminConnection | None] = relationship(
        back_populates="user", uselist=False, cascade="all, delete-orphan"
    )
    templates: Mapped[list[WorkoutTemplate]] = relationship(
        back_populates="user", cascade="all, delete-orphan"
    )
    sessions: Mapped[list[WorkoutSession]] = relationship(
        back_populates="user", cascade="all, delete-orphan"
    )
    progression_rules: Mapped[list[ProgressionRule]] = relationship(
        back_populates="user", cascade="all, delete-orphan"
    )
    schedules: Mapped[list[WorkoutSchedule]] = relationship(
        back_populates="user", cascade="all, delete-orphan"
    )
    personal_goals: Mapped[list[PersonalGoal]] = relationship(
        back_populates="user", cascade="all, delete-orphan"
    )


class Invite(Base):
    __tablename__ = "invites"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    code: Mapped[str] = mapped_column(String(64), unique=True, index=True, nullable=False)
    note: Mapped[str | None] = mapped_column(String(160), nullable=True)
    created_by_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    used_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class GarminConnection(Base):
    __tablename__ = "garmin_connections"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), unique=True, nullable=False
    )
    encrypted_tokens: Mapped[str | None] = mapped_column(Text, nullable=True)
    encrypted_mfa_state: Mapped[str | None] = mapped_column(Text, nullable=True)
    mfa_method: Mapped[str | None] = mapped_column(String(40), nullable=True)
    garmin_display_name: Mapped[str | None] = mapped_column(String(160), nullable=True)
    status: Mapped[str] = mapped_column(String(32), default="disconnected", nullable=False)
    last_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    last_synced_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    cached_dashboard_json: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False
    )

    user: Mapped[User] = relationship(back_populates="garmin_connection")


class WorkoutTemplate(Base):
    __tablename__ = "workout_templates"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=False)
    garmin_workout_id: Mapped[int | None] = mapped_column(BigInteger, index=True, nullable=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    sport_type: Mapped[str] = mapped_column(String(64), default="strength_training", nullable=False)
    blocks_json: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list, nullable=False)
    source: Mapped[str] = mapped_column(String(24), default="local", nullable=False)  # local | garmin
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False
    )

    user: Mapped[User] = relationship(back_populates="templates")


class WorkoutSession(Base):
    __tablename__ = "workout_sessions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=False)
    template_id: Mapped[int | None] = mapped_column(
        ForeignKey("workout_templates.id", ondelete="SET NULL"), nullable=True
    )
    garmin_workout_id: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    scheduled_date: Mapped[str | None] = mapped_column(String(16), nullable=True)  # YYYY-MM-DD
    sport_type: Mapped[str] = mapped_column(String(64), default="strength_training", nullable=False)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    status: Mapped[str] = mapped_column(String(24), default="in_progress", nullable=False)
    garmin_sync_status: Mapped[str] = mapped_column(String(24), default="not_synced", nullable=False)
    garmin_activity_id: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    garmin_sync_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    user: Mapped[User] = relationship(back_populates="sessions")
    sets: Mapped[list[SessionSet]] = relationship(
        back_populates="session",
        order_by="SessionSet.order_index",
        cascade="all, delete-orphan",
    )


class SessionSet(Base):
    __tablename__ = "session_sets"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    session_id: Mapped[int] = mapped_column(
        ForeignKey("workout_sessions.id", ondelete="CASCADE"), index=True, nullable=False
    )
    block_index: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    block_label: Mapped[str | None] = mapped_column(String(120), nullable=True)
    round_index: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    total_rounds: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    order_index: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    set_type: Mapped[str] = mapped_column(String(16), default="working", nullable=False)  # warmup | working
    garmin_category: Mapped[str] = mapped_column(String(80), default="UNKNOWN", nullable=False)
    garmin_exercise_name: Mapped[str] = mapped_column(String(120), default="", nullable=False)
    display_name: Mapped[str] = mapped_column(String(160), nullable=False)
    target_reps: Mapped[int | None] = mapped_column(Integer, nullable=True)
    actual_reps: Mapped[int | None] = mapped_column(Integer, nullable=True)
    target_weight_kg: Mapped[float | None] = mapped_column(Float, nullable=True)
    actual_weight_kg: Mapped[float | None] = mapped_column(Float, nullable=True)
    target_type: Mapped[str] = mapped_column(String(24), default="reps", nullable=False)  # reps | time | distance | lap_button
    target_duration_sec: Mapped[int | None] = mapped_column(Integer, nullable=True)
    target_distance_m: Mapped[float | None] = mapped_column(Float, nullable=True)
    target_summary: Mapped[str | None] = mapped_column(String(160), nullable=True)
    progression_note: Mapped[str | None] = mapped_column(String(200), nullable=True)
    duration_sec: Mapped[int] = mapped_column(Integer, default=40, nullable=False)
    rest_sec: Mapped[int] = mapped_column(Integer, default=90, nullable=False)
    completed: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    session: Mapped[WorkoutSession] = relationship(back_populates="sets")


class ProgressionRule(Base):
    __tablename__ = "progression_rules"
    __table_args__ = (
        UniqueConstraint("user_id", "garmin_category", "garmin_exercise_name", name="uq_user_exercise_rule"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=False)
    # Empty strings mean the user's global default rule
    garmin_category: Mapped[str] = mapped_column(String(80), default="", nullable=False)
    garmin_exercise_name: Mapped[str] = mapped_column(String(120), default="", nullable=False)
    increment_kg: Mapped[float] = mapped_column(Float, default=2.5, nullable=False)
    weight_tiers_json: Mapped[list[dict[str, Any]] | None] = mapped_column(JSON, nullable=True)
    rep_increment_bodyweight: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    update_garmin_template: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)

    user: Mapped[User] = relationship(back_populates="progression_rules")


class WorkoutSchedule(Base):
    __tablename__ = "workout_schedules"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=False)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    sport_type: Mapped[str] = mapped_column(String(64), default="strength_training", nullable=False)
    garmin_workout_id: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    template_id: Mapped[int | None] = mapped_column(
        ForeignKey("workout_templates.id", ondelete="SET NULL"), nullable=True
    )
    # once | weekly | every_x_days | monthly
    recurrence_type: Mapped[str] = mapped_column(String(24), default="once", nullable=False)
    start_date: Mapped[str] = mapped_column(String(16), nullable=False)  # YYYY-MM-DD
    end_date: Mapped[str | None] = mapped_column(String(16), nullable=True)  # YYYY-MM-DD
    weekdays_json: Mapped[list[int] | None] = mapped_column(JSON, nullable=True)  # 0=Mon .. 6=Sun
    interval_days: Mapped[int | None] = mapped_column(Integer, nullable=True)
    day_of_month: Mapped[int | None] = mapped_column(Integer, nullable=True)  # 1..31
    sync_to_garmin: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    # Map of "YYYY-MM-DD" -> Garmin workoutScheduleId for dates pushed to Garmin Connect
    garmin_synced_dates_json: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    user: Mapped[User] = relationship(back_populates="schedules")


class PersonalGoal(Base):
    __tablename__ = "personal_goals"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=False)
    # lifting_pr | running_pr
    goal_type: Mapped[str] = mapped_column(String(24), nullable=False)
    title: Mapped[str] = mapped_column(String(160), nullable=False)
    # Lifting PR fields
    garmin_category: Mapped[str | None] = mapped_column(String(80), nullable=True)
    garmin_exercise_name: Mapped[str | None] = mapped_column(String(120), nullable=True)
    target_weight_kg: Mapped[float | None] = mapped_column(Float, nullable=True)
    target_reps: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # Running PR fields (Garmin Personal Record typeId: 1=1K, 2=1Mi, 3=5K, 4=10K, 5=HM, 6=Marathon)
    garmin_pr_type_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    target_time_sec: Mapped[int | None] = mapped_column(Integer, nullable=True)
    sort_order: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    user: Mapped[User] = relationship(back_populates="personal_goals")
