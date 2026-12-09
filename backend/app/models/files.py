from __future__ import annotations

from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import (
    ARRAY,
    BigInteger,
    CheckConstraint,
    DateTime,
    Integer,
    FetchedValue,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import (
    DOUBLE_PRECISION,
    ENUM,
    JSONB,
    UUID as PostgresUUID,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base


# `other` is any file the model and drawing slots do not take, kept as a
# related file (R336): its own extension in storage, served as an
# attachment, never processed.
FILE_TYPE = ENUM("pdf", "image", "cad", "other", name="file_type", create_type=False)


class ProjectFile(Base):
    __tablename__ = "files"

    id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True, default=uuid4
    )
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    project_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    quick_review_item_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    name: Mapped[str] = mapped_column(Text, nullable=False)
    file_type: Mapped[str] = mapped_column(FILE_TYPE, nullable=False)
    current_version_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    created_by: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    deleted_by: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))


class FileVersion(Base):
    __tablename__ = "file_versions"
    __table_args__ = (
        UniqueConstraint(
            "file_id", "version_number", name="file_versions_file_id_version_number_key"
        ),
    )

    id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True, default=uuid4
    )
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    file_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    version_number: Mapped[int] = mapped_column(Integer, nullable=False)
    storage_path: Mapped[str] = mapped_column(Text, nullable=False)
    file_size_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False)
    mime_type: Mapped[str] = mapped_column(Text, nullable=False)
    content_hash: Mapped[str | None] = mapped_column(Text)
    uploaded_by: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    change_summary: Mapped[str | None] = mapped_column(Text)
    metadata_json: Mapped[dict[str, object]] = mapped_column(
        "metadata", JSONB, nullable=False, server_default=text("'{}'::jsonb")
    )
    cad_metadata_form: Mapped[dict[str, object]] = mapped_column(
        JSONB, nullable=False, server_default=text("'{}'::jsonb")
    )
    viewer_prefs: Mapped[dict[str, object] | None] = mapped_column(JSONB)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )


class FileVersionViewerPreference(Base):
    __tablename__ = "file_version_viewer_preferences"

    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    user_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), primary_key=True)
    file_version_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True
    )
    viewer_prefs: Mapped[dict[str, object]] = mapped_column(
        JSONB, nullable=False, server_default=text("'{}'::jsonb")
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )


class PartViewerPreference(Base):
    __tablename__ = "part_viewer_preferences"

    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    part_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), primary_key=True)
    user_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), primary_key=True)
    preferences: Mapped[dict[str, object]] = mapped_column(
        JSONB, nullable=False, server_default=text("'{}'::jsonb")
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )


class ProjectDraft(Base):
    __tablename__ = "project_drafts"
    __table_args__ = (UniqueConstraint("user_id", name="project_drafts_user_id_key"),)

    id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True, default=uuid4
    )
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    user_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    template_id: Mapped[str | None] = mapped_column(Text)
    extracted: Mapped[dict[str, object]] = mapped_column(
        JSONB, nullable=False, server_default=text("'{}'::jsonb")
    )
    form_fields: Mapped[dict[str, object]] = mapped_column(
        JSONB, nullable=False, server_default=text("'{}'::jsonb")
    )
    prepared_project_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    prepared_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )


class ProjectDraftFile(Base):
    __tablename__ = "project_draft_files"
    __table_args__ = (
        UniqueConstraint(
            "draft_id",
            "storage_path",
            name="project_draft_files_draft_id_storage_path_key",
        ),
    )

    id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True, default=uuid4
    )
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    draft_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    user_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    storage_path: Mapped[str] = mapped_column(Text, nullable=False)
    file_name: Mapped[str] = mapped_column(Text, nullable=False)
    file_size_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False)
    mime_type: Mapped[str] = mapped_column(Text, nullable=False)
    file_type: Mapped[str] = mapped_column(FILE_TYPE, nullable=False)
    upload_order: Mapped[int] = mapped_column(Integer, nullable=False)
    prepared_file_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    prepared_file_version_id: Mapped[UUID | None] = mapped_column(
        PostgresUUID(as_uuid=True)
    )
    prepared_storage_path: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )


class FileUploadReservation(Base):
    __tablename__ = "file_upload_reservations"
    __table_args__ = (
        UniqueConstraint(
            "actor_user_id",
            "operation_id",
            name="file_upload_reservations_actor_user_id_operation_id_key",
        ),
    )

    id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True, default=uuid4
    )
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    actor_user_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), nullable=False
    )
    operation_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), nullable=False
    )
    request_hash: Mapped[str] = mapped_column(Text, nullable=False)
    owner_kind: Mapped[str] = mapped_column(Text, nullable=False)
    draft_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    project_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    quick_review_item_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    part_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    change_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    revision_plan_id: Mapped[UUID | None] = mapped_column(
        PostgresUUID(as_uuid=True)
    )
    file_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    file_version_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    draft_file_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    replace_draft_file_id: Mapped[UUID | None] = mapped_column(
        PostgresUUID(as_uuid=True)
    )
    version_number: Mapped[int | None] = mapped_column(Integer)
    file_name: Mapped[str] = mapped_column(Text, nullable=False)
    file_type: Mapped[str] = mapped_column(FILE_TYPE, nullable=False)
    content_type: Mapped[str] = mapped_column(Text, nullable=False)
    size_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False)
    checksum_sha256: Mapped[str | None] = mapped_column(Text)
    staging_bucket: Mapped[str] = mapped_column(Text, nullable=False)
    staging_path: Mapped[str] = mapped_column(Text, nullable=False)
    committed_bucket: Mapped[str] = mapped_column(Text, nullable=False)
    committed_path: Mapped[str] = mapped_column(Text, nullable=False)
    reservation_version: Mapped[int] = mapped_column(
        Integer, nullable=False, server_default=text("1")
    )
    state: Mapped[str] = mapped_column(
        Text, nullable=False, server_default=text("'pending'::text")
    )
    object_metadata: Mapped[dict[str, object]] = mapped_column(
        JSONB, nullable=False, server_default=text("'{}'::jsonb")
    )
    result: Mapped[dict[str, object] | None] = mapped_column(JSONB)
    expires_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=text("clock_timestamp()"),
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=text("clock_timestamp()"),
    )
    finalized_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    consumed_by_checkin_id: Mapped[UUID | None] = mapped_column(
        PostgresUUID(as_uuid=True)
    )
    consumed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    change_summary: Mapped[str | None] = mapped_column(Text)
    cad_metadata_form: Mapped[dict[str, object]] = mapped_column(
        JSONB, nullable=False, server_default=text("'{}'::jsonb")
    )


class FileUploadCleanupWork(Base):
    __tablename__ = "file_upload_cleanup_work"
    __table_args__ = (
        UniqueConstraint(
            "bucket_id",
            "storage_path",
            name="file_upload_cleanup_work_bucket_id_storage_path_key",
        ),
    )

    id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True, default=uuid4
    )
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    actor_user_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    quick_review_item_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    reservation_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    bucket_id: Mapped[str] = mapped_column(Text, nullable=False)
    storage_path: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=text("clock_timestamp()"),
    )
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Part(Base):
    __tablename__ = "parts"

    description: Mapped[str | None] = mapped_column(Text)
    __mapper_args__ = {"eager_defaults": True}

    identity_row_version: Mapped[int] = mapped_column(
        BigInteger, nullable=False, server_default=text("1"), server_onupdate=FetchedValue()
    )

    id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True, default=uuid4
    )
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    project_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    # 'assembly' holds children and never files; 'part' is a leaf holding the
    # fileset. Both are Parts — in CAD an assembly *is* a part.
    kind: Mapped[str] = mapped_column(
        Text, nullable=False, server_default=text("'part'::text")
    )
    # Strict single parent, acyclic. Null marks a project's one root assembly.
    parent_part_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    part_number: Mapped[str | None] = mapped_column(Text)
    component_ref: Mapped[str | None] = mapped_column(Text)
    current_release_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    # Soft deletion, because assembly revisions pin Parts and a pin is history.
    # `revision_children` holds the child with ON DELETE RESTRICT, so a hard
    # delete of a pinned Part is refused outright — excluding it from the live
    # composition is the only way to remove one.
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    deleted_by: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    # Definition archive (change 3) is distinct from soft deletion: an
    # archived definition stays catalog-resolvable with its files and history
    # but cannot be placed. Only a quiescent, unused, non-root definition may
    # transition (a database guard backs the application checks).
    archived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    archived_by: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    created_by: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )

    # Display-only content provenance; never a write-conflict token.
    content_updated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Node(Base):
    __tablename__ = "nodes"

    id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True, default=uuid4
    )
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    part_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    kind: Mapped[str] = mapped_column(Text, nullable=False)
    parent_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    label: Mapped[str | None] = mapped_column(Text)
    # Revision N of this Part: an integer restarting at 1 per Part and advancing
    # by one. Null on change nodes, immutable once a release is written.
    revision_number: Mapped[int | None] = mapped_column(Integer)
    # Why this revision exists: baseline, checkin or freeze — how the content
    # was produced, not whether an approval gated it, which is why a governed
    # release is still a checkin. Required on every release and forbidden on
    # changes: a revision with no fileset and no stated cause cannot explain
    # itself in a version graph, which is exactly what an assembly revision is.
    release_reason: Mapped[str | None] = mapped_column(Text)
    released_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    released_by: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    promoted_checkin_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    incorporates_node_id: Mapped[UUID | None] = mapped_column(
        PostgresUUID(as_uuid=True)
    )
    change_state: Mapped[str | None] = mapped_column(Text)
    path: Mapped[str | None] = mapped_column(Text)
    based_on_release_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    archived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    archive_reason: Mapped[str | None] = mapped_column(Text)
    # Set on the Change nodes authorizing a governed move or delete. Every one
    # of them has to be approved before the operation executes, which is what
    # "both sides agree" means for an edit that changes two Assemblies at once.
    structural_operation_id: Mapped[UUID | None] = mapped_column(
        PostgresUUID(as_uuid=True)
    )
    created_by: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )


class Checkin(Base):
    __tablename__ = "checkins"

    id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True, default=uuid4
    )
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    node_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    revision_plan_id: Mapped[UUID | None] = mapped_column(
        PostgresUUID(as_uuid=True)
    )
    seq: Mapped[int] = mapped_column(Integer, nullable=False)
    checked_in_by: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), nullable=False
    )
    checked_in_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    note: Mapped[str] = mapped_column(
        Text, nullable=False, server_default=text("''::text")
    )
    proposed_part_number: Mapped[str | None] = mapped_column(Text)
    tags: Mapped[list[str]] = mapped_column(
        ARRAY(Text), nullable=False, server_default=text("'{}'::text[]")
    )
    composite_hash: Mapped[str] = mapped_column(Text, nullable=False)


class PartMember(Base):
    __tablename__ = "part_members"

    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    part_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), primary_key=True)
    file_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), primary_key=True)
    role: Mapped[str] = mapped_column(Text, nullable=False)
    added_by: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    added_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )


class RevisionChild(Base):
    """One child pinned by an assembly release.

    A leaf revision's content is its fileset; an assembly's is this — for each
    child, the exact child revision current when the assembly was frozen. Rows
    are history: nothing updates or deletes one, and the grant withholds both
    privileges rather than relying on a trigger to say so.
    """

    __tablename__ = "revision_children"

    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    release_node_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True
    )
    parent_part_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), nullable=False
    )
    child_part_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True
    )
    child_release_node_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )


class ProjectProductRoot(Base):
    """The explicit Product Structure root of a project.

    Exactly one row per project, naming the one live root Assembly definition.
    Once definitions can be unplaced, a null `parent_part_id` stops meaning
    "root", so the root is an explicit association rather than an inference.
    """

    __tablename__ = "project_product_roots"

    project_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True
    )
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    root_part_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), nullable=False
    )
    # The internal Product Structure epoch: a positive counter advanced
    # exactly once per committed structural transaction (a database trigger
    # enforces the exact +1). The public `structure_version` token is an
    # opaque scope-bound encoding of this value — the integer never leaves
    # the backend.
    structure_epoch: Mapped[int] = mapped_column(
        BigInteger, nullable=False, server_default=text("1")
    )
    # The irreversible Product Structure authority boundary.  The first
    # committed post-state that cannot be represented by one legacy parent
    # per definition sets both fields in the same transaction.  They are
    # append-only at the database boundary and remain set even if later
    # removals happen to make the live graph tree-shaped again.
    compatibility_latched_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True)
    )
    compatibility_latched_by_operation_id: Mapped[UUID | None] = mapped_column(
        PostgresUUID(as_uuid=True)
    )
    created_by: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )


class AssemblyUsage(Base):
    """One direct physical placement of a child definition in an Assembly.

    Repeated parent/child pairs are independent rows, each with its own scalar
    quantity. A usage ID survives move, replacement, and
    metadata edits; removal retires the row instead of deleting it, and a later
    re-add allocates a new ID. Every mutation, including retirement, consumes
    and advances `row_version` (a database trigger enforces the exact +1).
    """

    __tablename__ = "assembly_usages"

    quantity: Mapped[int] = mapped_column(Integer, nullable=False, server_default=text("1"))

    id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True, default=uuid4
    )
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    project_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    parent_assembly_part_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), nullable=False
    )
    child_part_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), nullable=False
    )
    occurrence_name: Mapped[str | None] = mapped_column(Text)
    reference_designator: Mapped[str | None] = mapped_column(Text)
    local_transform: Mapped[list[float]] = mapped_column(
        ARRAY(DOUBLE_PRECISION), nullable=False
    )
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    row_version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    created_by: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    retired_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    retired_by: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    # The revision this place shows; null follows the latest (R249, R250).
    # The composite key keeps it a node of the placed part; kind = 'release'
    # is checked by the route.
    pinned_release_node_id: Mapped[UUID | None] = mapped_column(
        PostgresUUID(as_uuid=True)
    )


class AssemblyRevisionUsage(Base):
    """The complete immutable placement snapshot an Assembly release pins.

    One row per (release, usage), copying the exact child release and every
    revision-significant placement field observed when frozen. Insert and read
    only by grant: history never resolves through the mutable usage row.
    """

    __tablename__ = "assembly_revision_usages"

    quantity: Mapped[int] = mapped_column(Integer, nullable=False, server_default=text("1"))

    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    project_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    release_node_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True
    )
    usage_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), primary_key=True)
    parent_assembly_part_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), nullable=False
    )
    child_part_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), nullable=False
    )
    child_release_node_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), nullable=False
    )
    occurrence_name: Mapped[str | None] = mapped_column(Text)
    reference_designator: Mapped[str | None] = mapped_column(Text)
    local_transform: Mapped[list[float]] = mapped_column(
        ARRAY(DOUBLE_PRECISION), nullable=False
    )
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False)
    usage_row_version: Mapped[int] = mapped_column(Integer, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )


class ProductStructureOperation(Base):
    """One immutable Product Structure intent envelope (change 3).

    Identity, idempotency, captured preconditions and provenance are frozen at
    insert; only lifecycle columns advance (state, error, result, timestamps).
    The captured mode field remains historical provenance for old operations;
    new composition operations always capture ``governed``.
    """

    __tablename__ = "product_structure_operations"

    id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True, default=uuid4
    )
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    project_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    actor_user_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    command_kind: Mapped[str] = mapped_column(Text, nullable=False)
    idempotency_key: Mapped[str] = mapped_column(Text, nullable=False)
    intent_fingerprint: Mapped[str] = mapped_column(Text, nullable=False)
    captured_epoch: Mapped[int] = mapped_column(BigInteger, nullable=False)
    captured_flow_mode: Mapped[str] = mapped_column(Text, nullable=False)
    state: Mapped[str] = mapped_column(Text, nullable=False)
    error_code: Mapped[str | None] = mapped_column(Text)
    result: Mapped[dict | None] = mapped_column(JSONB)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class ProductStructureOperationItem(Base):
    """One ordered typed intent item of one operation. Append-only."""

    __tablename__ = "product_structure_operation_items"

    operation_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True
    )
    position: Mapped[int] = mapped_column(Integer, primary_key=True)
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    project_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    item_kind: Mapped[str] = mapped_column(Text, nullable=False)
    payload: Mapped[dict] = mapped_column(JSONB, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )


class CheckinFile(Base):
    __tablename__ = "checkin_files"

    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    checkin_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True
    )
    file_version_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True
    )
    role: Mapped[str] = mapped_column(Text, nullable=False)


class RelatedFileAssociation(Base):
    """One supplemental (Related) association of a File Version to a Check-in.

    Additive metadata, never native fileset membership: association inserts
    nothing into `checkin_files`, and removal is a compare-and-set soft delete
    that leaves the underlying project file untouched. Provenance is
    append-only — association identity/classification/provenance are written
    once at insert, and only the removal columns may ever be updated (the
    database grant enforces this). Re-association after removal is a new row.
    """

    __tablename__ = "related_file_associations"
    __table_args__ = (
        UniqueConstraint("org_id", "id", name="related_file_associations_org_id_id_key"),
        CheckConstraint(
            "classification in ('analysis', 'test', 'datasheet', 'photo',"
            " 'document', 'others')",
            name="related_file_associations_classification_check",
        ),
        CheckConstraint(
            "(removed_at is null and removed_by is null and removed_operation_id"
            " is null) or (removed_at is not null and removed_by is not null and"
            " removed_operation_id is not null)",
            name="related_file_associations_removal_provenance_check",
        ),
    )

    id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True, default=uuid4
    )
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    checkin_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    file_version_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), nullable=False
    )
    classification: Mapped[str] = mapped_column(Text, nullable=False)
    associated_by: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), nullable=False
    )
    associated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    associated_operation_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), nullable=False
    )
    removed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    removed_by: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    removed_operation_id: Mapped[UUID | None] = mapped_column(
        PostgresUUID(as_uuid=True)
    )


class VersionCommandReceipt(Base):
    __tablename__ = "version_command_receipts"

    actor_user_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True
    )
    command_kind: Mapped[str] = mapped_column(Text, primary_key=True)
    idempotency_key: Mapped[str] = mapped_column(Text, primary_key=True)
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    operation_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), nullable=False
    )
    request_hash: Mapped[str] = mapped_column(Text, nullable=False)
    project_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    result: Mapped[dict[str, object]] = mapped_column(JSONB, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=text("clock_timestamp()"),
    )


class DeletionOperationRow(Base):
    __tablename__ = "deletion_operations"
    __table_args__ = (
        UniqueConstraint(
            "actor_user_id",
            "target_kind",
            "idempotency_key",
            name="deletion_operations_actor_user_id_target_kind_idempotency_k_key",
        ),
    )

    actor_user_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True
    )
    operation_id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True
    )
    org_id: Mapped[UUID] = mapped_column(PostgresUUID(as_uuid=True), nullable=False)
    idempotency_key: Mapped[str] = mapped_column(Text, nullable=False)
    request_hash: Mapped[str] = mapped_column(Text, nullable=False)
    target_kind: Mapped[str] = mapped_column(Text, nullable=False)
    project_ids: Mapped[list[UUID]] = mapped_column(
        ARRAY(PostgresUUID(as_uuid=True)), nullable=False
    )
    file_id: Mapped[UUID | None] = mapped_column(PostgresUUID(as_uuid=True))
    state: Mapped[str] = mapped_column(Text, nullable=False)
    result: Mapped[dict[str, object]] = mapped_column(JSONB, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=text("clock_timestamp()"),
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=text("clock_timestamp()"),
    )
