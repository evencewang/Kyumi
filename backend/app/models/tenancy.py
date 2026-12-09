from __future__ import annotations

from datetime import datetime
from uuid import UUID

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import ENUM, UUID as PostgresUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base


INVITE_STATUS = ENUM(
    "pending",
    "accepted",
    "expired",
    "revoked",
    name="invite_status",
    create_type=False,
)
PROJECT_STATUS = ENUM(
    "active",
    "archived",
    "creating",
    name="project_status",
    create_type=False,
)
class Profile(Base):
    """Global account profile; intentionally has no tenant key."""

    __tablename__ = "profiles"

    id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), primary_key=True)
    email: Mapped[str] = mapped_column(Text, nullable=False)
    full_name: Mapped[str] = mapped_column(
        Text,
        nullable=False,
        server_default=text("''::text"),
    )
    avatar_url: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=text("now()"),
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=text("now()"),
    )


class Organization(Base):
    __tablename__ = "organizations"
    __table_args__ = (
        UniqueConstraint("org_id", "id", name="organizations_org_id_id_key"),
        CheckConstraint("org_id = id", name="organizations_org_id_matches_id"),
    )

    id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True),
        primary_key=True,
        server_default=text("gen_random_uuid()"),
    )
    name: Mapped[str] = mapped_column(Text, nullable=False)
    slug: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=text("now()"),
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=text("now()"),
    )
    lifecycle_state: Mapped[str] = mapped_column(
        Text,
        nullable=False,
        server_default=text("'active'::text"),
    )
    lifecycle_revision: Mapped[int] = mapped_column(
        BigInteger,
        nullable=False,
        server_default=text("0"),
    )
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)


class OrganizationMember(Base):
    __tablename__ = "org_members"
    __table_args__ = (
        UniqueConstraint("org_id", "id", name="org_members_org_id_id_key"),
        UniqueConstraint(
            "org_id",
            "user_id",
            name="org_members_org_id_user_id_key",
        ),
    )

    id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True),
        primary_key=True,
        server_default=text("gen_random_uuid()"),
    )
    org_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True),
        ForeignKey("public.organizations.id", ondelete="CASCADE"),
        nullable=False,
    )
    user_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True),
        ForeignKey("public.profiles.id", ondelete="CASCADE"),
        nullable=False,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=text("now()"),
    )
    role_key: Mapped[str] = mapped_column(Text, nullable=False)


class OrganizationPlanFact(Base):
    """Persisted billing facts; authorization meaning stays in Python."""

    __tablename__ = "organization_plan_facts"
    __table_args__ = (
        CheckConstraint(
            "plan_key in ('plan.core', 'plan.pro', 'plan.max')",
            name="organization_plan_facts_plan_key_check",
        ),
        CheckConstraint(
            "lifecycle_state in ('active', 'past_due', 'canceled')",
            name="organization_plan_facts_lifecycle_state_check",
        ),
    )

    org_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True),
        ForeignKey("public.organizations.id", ondelete="CASCADE"),
        primary_key=True,
    )
    plan_key: Mapped[str] = mapped_column(
        Text,
        nullable=False,
        server_default=text("'plan.core'::text"),
    )
    lifecycle_state: Mapped[str] = mapped_column(
        Text,
        nullable=False,
        server_default=text("'active'::text"),
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=text("now()"),
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=text("now()"),
    )


class OrganizationInvite(Base):
    __tablename__ = "org_invites"
    __table_args__ = (
        UniqueConstraint("org_id", "id", name="org_invites_org_id_id_key"),
        CheckConstraint("email = lower(trim(email))", name="org_invites_email_normalized"),
        CheckConstraint("role_key like 'org.%'", name="org_invites_role_scope"),
    )

    id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True),
        primary_key=True,
        server_default=text("gen_random_uuid()"),
    )
    org_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True),
        ForeignKey("public.organizations.id", ondelete="CASCADE"),
        nullable=False,
    )
    email: Mapped[str] = mapped_column(Text, nullable=False)
    role_key: Mapped[str] = mapped_column(Text, nullable=False)
    token: Mapped[str] = mapped_column(
        Text,
        nullable=False,
        unique=True,
        server_default=text("encode(gen_random_bytes(32), 'hex'::text)"),
    )
    status: Mapped[str] = mapped_column(
        INVITE_STATUS,
        nullable=False,
        server_default=text("'pending'::invite_status"),
    )
    invited_by: Mapped[UUID | None] = mapped_column(
        PostgresUUID(as_uuid=True),
        ForeignKey("public.profiles.id", ondelete="SET NULL"),
    )
    expires_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=text("now() + interval '14 days'"),
    )
    accepted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=text("now()"),
    )


class Project(Base):
    __tablename__ = "projects"
    __table_args__ = (
        UniqueConstraint("org_id", "id", name="projects_org_id_id_key"),
    )

    id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True),
        primary_key=True,
        server_default=text("gen_random_uuid()"),
    )
    org_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True),
        ForeignKey("public.organizations.id", ondelete="CASCADE"),
        nullable=False,
    )
    # Nullable since 20260721222320_no_silent_decisions: a project can be
    # created before anyone has decided what to call it.
    name: Mapped[str | None] = mapped_column(Text)
    project_number: Mapped[str | None] = mapped_column(Text)
    description: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(
        PROJECT_STATUS,
        nullable=False,
        server_default=text("'active'::project_status"),
    )
    created_by: Mapped[UUID | None] = mapped_column(
        PostgresUUID(as_uuid=True),
        ForeignKey("public.profiles.id", ondelete="SET NULL"),
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=text("now()"),
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=text("now()"),
    )

    # Display-only content provenance; never a write-conflict token.
    content_updated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    # Archive/restore boundary used by each account's recent-project state.
    recents_epoch: Mapped[int] = mapped_column(
        BigInteger, nullable=False, server_default=text("0")
    )
