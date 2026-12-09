from __future__ import annotations

from datetime import datetime
from uuid import UUID

from sqlalchemy import ARRAY, BigInteger, CheckConstraint, DateTime, ForeignKey, ForeignKeyConstraint, Text, UniqueConstraint, text
from sqlalchemy.dialects.postgresql import UUID as PostgresUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base


class ProjectGroup(Base):
    __tablename__ = "project_groups"
    __table_args__ = (
        UniqueConstraint("org_id", "id", name="project_groups_org_id_id_key"),
        CheckConstraint("visibility in ('just_me', 'everyone')", name="project_groups_visibility_check"),
    )

    id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), primary_key=True, server_default=text("gen_random_uuid()"))
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), ForeignKey("public.organizations.id", ondelete="CASCADE"), nullable=False)
    creator_user_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), ForeignKey("public.profiles.id", ondelete="CASCADE"), nullable=False)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    description: Mapped[str | None] = mapped_column(Text)
    visibility: Mapped[str] = mapped_column(Text, nullable=False, server_default=text("'just_me'"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("now()"))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("now()"))
    version: Mapped[int] = mapped_column(BigInteger, nullable=False, server_default=text("1"))
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    restore_project_ids: Mapped[list[UUID] | None] = mapped_column(ARRAY(PostgresUUID(as_uuid=True)))
    creation_operation_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    creation_request_hash: Mapped[str | None] = mapped_column(Text)



class ProjectGroupMembership(Base):
    __tablename__ = "project_group_memberships"
    __table_args__ = (
        ForeignKeyConstraint(("org_id", "group_id"), ("public.project_groups.org_id", "public.project_groups.id"), name="project_group_memberships_group_fkey", ondelete="CASCADE"),
        ForeignKeyConstraint(("org_id", "project_id"), ("public.projects.org_id", "public.projects.id"), name="project_group_memberships_project_fkey", ondelete="CASCADE"),
    )

    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    group_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), primary_key=True)
    project_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), primary_key=True)
    added_by: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True), ForeignKey("public.profiles.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("now()"))
