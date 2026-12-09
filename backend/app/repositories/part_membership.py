from __future__ import annotations

import hashlib
import json
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Literal
from uuid import UUID, uuid4

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.drafts import Draft
from app.models.files import (
    AssemblyUsage,
    Checkin,
    CheckinFile,
    FileVersion,
    Node,
    Part,
    PartMember,
    ProjectFile,
    RelatedFileAssociation,
)
from app.operations.part_fileset import part_file_role_or_none
from app.repositories.files import blocked_file_extension
from app.repositories import product_structure
from app.repositories.activity import (
    append_checkin_created,
    append_checkin_file_recorded,
    append_checkin_file_removed,
    append_checkin_file_replaced,
    append_related_file_associated,
    append_revision_released,
)


def baseline_release(
    *,
    organization_id: UUID,
    part_id: UUID,
    actor_user_id: UUID | None,
    now: datetime,
    revision_number: int = 1,
) -> Node:
    """The first revision every Part is born at, Revision 1 unless the
    creator named another (R334).

    Three paths create Parts — a leaf from its first check-in, an assembly from
    the create command, and a project's root assembly from project creation —
    and all three mint this. Only this function knows how, because when the
    root's copy lived in a database trigger it drifted from the service's copy
    within a day.

    The caller sets `promoted_checkin_id` afterwards if there is a fileset to
    promote. A node born with no file has none: its first revision is empty
    (R163). Earlier numbers never existed, and every later revision counts up
    from this one; the baseline is the release with no parent.
    """
    return Node(
        id=uuid4(),
        org_id=organization_id,
        part_id=part_id,
        kind="release",
        parent_id=None,
        label=None,
        revision_number=revision_number,
        release_reason="baseline",
        released_at=now,
        released_by=actor_user_id,
        created_by=actor_user_id,
        created_at=now,
        updated_at=now,
    )


def root_assembly_name(project_name: str | None) -> str:
    """What a project's root assembly is called.

    The caller passes the Assembly name, or the project name when none was
    given (R138). A blank one lands on the fallback, so the tree never renders
    a blank row nobody can point at; renaming the project leaves it alone.
    """
    return (project_name or "").strip() or "Product"


async def create_project_root_assembly(
    session: AsyncSession,
    *,
    organization_id: UUID,
    project_id: UUID,
    project_name: str | None,
    actor_user_id: UUID | None,
    revisionless: bool = False,
    revision_number: int = 1,
) -> Part:
    """Give a new project its real root assembly.

    The root is born at an empty first revision (a baseline release, no
    Check-in; R66, R67), Revision 1 unless the project's creator named
    another (R334; batch 03, 03h). Revisionless mode creates the same real root and
    association with no release at all, for Quick Review's new-project
    assignment, which mints the root's Revision 1 with its placements. The
    mode is the caller's policy decision; this helper stays free of settings
    lookup.
    `project_product_roots` (unique per project) says at most one root; this
    says at least one. It is a plain helper rather than a trigger because
    creating something is work, and a rootless project is one the tree read
    cannot render at all — a failure both project-creation paths must be
    unable to cause, which a shared function achieves without hiding two
    inserts inside a write to a different table.
    """
    root = Part(
        id=uuid4(),
        org_id=organization_id,
        project_id=project_id,
        kind="assembly",
        parent_part_id=None,
        name=root_assembly_name(project_name),
        created_by=actor_user_id,
        created_at=datetime.now(UTC),
        updated_at=datetime.now(UTC),
    )
    session.add(root)
    await session.flush()

    if not revisionless:
        baseline = baseline_release(
            organization_id=organization_id,
            part_id=root.id,
            actor_user_id=actor_user_id,
            now=root.created_at,
            revision_number=revision_number,
        )
        session.add(baseline)
        await session.flush()
        root.current_release_id = baseline.id
        await session.flush()
    await product_structure.mirror_root_created(
        session,
        organization_id=organization_id,
        project_id=project_id,
        root_part_id=root.id,
        actor_user_id=actor_user_id,
        now=root.created_at,
    )
    return root


class PartMembershipRepositoryError(RuntimeError):
    def __init__(
        self,
        code: str,
        *,
        details: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(code)
        self.code = code
        self.details = details or {}


async def release_removed_part_fileset(
    session: AsyncSession,
    *,
    organization_id: UUID,
    part_ids: Iterable[UUID],
) -> None:
    """Give a removed Part's files back. Callers pass only soft-deleted Parts.

    `part_members` is unique per file org-wide, so a tombstone that kept its
    rows would hold those files against every future Part.
    """
    ids = sorted(set(part_ids), key=str)
    if not ids:
        return
    _parts = list(
        (
            await session.execute(
                select(Part).where(Part.org_id == organization_id, Part.id.in_(ids))
            )
        ).scalars()
    )
    await session.execute(
        delete(PartMember).where(
            PartMember.org_id == organization_id, PartMember.part_id.in_(ids)
        )
    )
    await session.flush()


async def _live_holders(
    session: AsyncSession,
    *,
    organization_id: UUID,
    file_ids: Iterable[UUID],
) -> list[PartMember]:
    """Which of these files a live Part holds, freeing the ones a tombstone does.

    Removal releases the fileset, so this only ever finds rows a delete that ran
    before that did left behind. There is no backfill; this is the repair.
    """
    ids = sorted(set(file_ids), key=str)
    if not ids:
        return []
    rows = (
        await session.execute(
            select(PartMember, Part.deleted_at)
            .join(
                Part,
                (Part.org_id == PartMember.org_id) & (Part.id == PartMember.part_id),
            )
            .where(PartMember.org_id == organization_id, PartMember.file_id.in_(ids))
            .order_by(PartMember.file_id)
        )
    ).all()
    await release_removed_part_fileset(
        session,
        organization_id=organization_id,
        part_ids=[
            member.part_id for member, deleted_at in rows if deleted_at is not None
        ],
    )
    return [member for member, deleted_at in rows if deleted_at is None]


@dataclass(frozen=True, slots=True)
class CreatedDefinitionBaseline:
    """A newly-created definition and its truthful Revision 1 snapshot."""

    part: Part
    release: Node
    members: tuple[PartMember, ...]
    usages: tuple[AssemblyUsage, ...] = ()


@dataclass(frozen=True, slots=True)
class InitialAssemblyUsage:
    """One direct placement written with a brand-new Assembly's Revision 1.

    The caller plans these bottom-up and authorizes the owning workflow.  This
    constructor is deliberately not a public replace-baseline API: it is the
    one internal boundary shared by new-assembly creation and Quick Review's
    assignment. The placement follows the child's latest revision;
    Revision 1 records no child revision (principle 7).
    """

    usage_id: UUID
    child_part_id: UUID
    occurrence_name: str | None
    reference_designator: str | None
    local_transform: tuple[float, ...]
    sort_order: int


async def create_assembly_initial_release(
    session: AsyncSession,
    *,
    organization_id: UUID,
    project_id: UUID,
    actor_user_id: UUID,
    assembly: Part,
    initial_usages: Iterable[InitialAssemblyUsage] = (),
    release_id: UUID | None = None,
    now: datetime | None = None,
    starting_revision: int = 1,
) -> tuple[Node, tuple[AssemblyUsage, ...]]:
    """Mint an already-locked existing Assembly's initial Revision 1.

    Shared by new-assembly creation and Quick Review's assignment: the
    baseline release, the live usages and the
    assembly's current-release pointer, all in the caller's transaction. No
    usage is pinned to a child revision (principle 7). The caller locks the
    assembly and authorizes its own workflow; no Check-in is created here.
    """
    created_at = now or datetime.now(UTC)
    usage_specs = tuple(initial_usages)
    if len({usage.usage_id for usage in usage_specs}) != len(usage_specs) or any(
        len(usage.local_transform) != 16 for usage in usage_specs
    ):
        raise PartMembershipRepositoryError("command_invalid")
    release = baseline_release(
        organization_id=organization_id,
        part_id=assembly.id,
        actor_user_id=actor_user_id,
        revision_number=starting_revision,
        now=created_at,
    )
    if release_id is not None:
        release.id = release_id
    session.add(release)
    await session.flush()

    usages = tuple(
        AssemblyUsage(
            id=usage.usage_id,
            org_id=organization_id,
            project_id=project_id,
            parent_assembly_part_id=assembly.id,
            child_part_id=usage.child_part_id,
            occurrence_name=usage.occurrence_name,
            reference_designator=usage.reference_designator,
            local_transform=list(usage.local_transform),
            sort_order=usage.sort_order,
            row_version=1,
            created_by=actor_user_id,
            created_at=created_at,
            updated_at=created_at,
        )
        for usage in usage_specs
    )
    if usages:
        session.add_all([*usages])
        await session.flush()

    assembly.current_release_id = release.id
    await session.flush()
    return release, usages


def _member_role(file: ProjectFile) -> str:
    """The role a node's own file takes. A type no slot takes (`other`) is
    not the node's record: it is kept as a related file (R336)."""

    role = part_file_role_or_none(file.file_type)
    if role is None:
        raise PartMembershipRepositoryError("slot_mismatch")
    return role


async def create_definition_baseline(
    session: AsyncSession,
    *,
    organization_id: UUID,
    project_id: UUID,
    actor_user_id: UUID,
    definition_id: UUID,
    name: str,
    kind: Literal["part", "assembly"],
    file_ids: Iterable[UUID] = (),
    initial_usages: Iterable[InitialAssemblyUsage] = (),
    release_id: UUID | None = None,
    now: datetime | None = None,
    starting_revision: int = 1,
    related_files: Sequence[NewRelatedFile] = (),
    operation_id: UUID | None = None,
) -> CreatedDefinitionBaseline:
    """Create one unplaced definition with a complete, truthful baseline.

    This internal constructor is capability-neutral: callers authorize their
    workflow before invoking it.  It validates and locks the exact file set,
    derives member roles, snapshots current immutable file versions into a
    Checkin, promotes that Checkin from Revision 1, and leaves the definition
    unplaced for explicit Usage commands. A part or an assembly may be born
    with files or with none: a component takes its model like a part and no
    child is made from it (R33), and a node added later has an empty
    Revision 1 (R69, R163).
    """
    canonical_name = name.strip()
    ids = sorted(set(file_ids), key=str)
    usage_specs = tuple(initial_usages)
    if not canonical_name:
        raise PartMembershipRepositoryError("command_invalid")
    if kind == "part" and usage_specs:
        raise PartMembershipRepositoryError("part_cannot_have_usages")
    if len({usage.usage_id for usage in usage_specs}) != len(usage_specs) or any(
        len(usage.local_transform) != 16 for usage in usage_specs
    ):
        raise PartMembershipRepositoryError("command_invalid")

    files_by_id: dict[UUID, ProjectFile] = {}
    versions_by_file: dict[UUID, FileVersion] = {}
    role_by_file: dict[UUID, str] = {}
    if ids:
        project_files = list(
            (
                await session.execute(
                    select(ProjectFile)
                    .where(
                        ProjectFile.org_id == organization_id,
                        ProjectFile.id.in_(ids),
                    )
                    .order_by(ProjectFile.id)
                    .with_for_update()
                )
            ).scalars()
        )
        files_by_id = {file.id: file for file in project_files}
        if set(files_by_id) != set(ids) or any(
            file.project_id != project_id or file.deleted_at is not None
            for file in project_files
        ):
            raise PartMembershipRepositoryError("file_not_found")
        existing = await _live_holders(
            session, organization_id=organization_id, file_ids=ids
        )
        if existing:
            raise PartMembershipRepositoryError(
                "file_grouped",
                details={"part_id": str(existing[0].part_id)},
            )
        current_versions = list(
            (
                await session.execute(
                    select(FileVersion)
                    .where(
                        FileVersion.org_id == organization_id,
                        FileVersion.id.in_(
                            [file.current_version_id for file in project_files]
                        ),
                    )
                    .order_by(FileVersion.id)
                    .with_for_update()
                )
            ).scalars()
        )
        versions_by_file = {version.file_id: version for version in current_versions}
        if any(
            (version := versions_by_file.get(file_id)) is None
            or version.id != files_by_id[file_id].current_version_id
            or version.content_hash is None
            or len(version.content_hash) != 64
            for file_id in ids
        ):
            raise PartMembershipRepositoryError("fileset_incomplete")
        role_by_file = {
            file_id: _member_role(files_by_id[file_id]) for file_id in ids
        }

    created_at = now or datetime.now(UTC)
    part = Part(
        id=definition_id,
        org_id=organization_id,
        project_id=project_id,
        kind=kind,
        parent_part_id=None,
        name=canonical_name,
        created_by=actor_user_id,
        created_at=created_at,
        updated_at=created_at,
    )
    members = tuple(
        PartMember(
            org_id=organization_id,
            part_id=definition_id,
            file_id=file_id,
            role=role_by_file[file_id],
            added_by=actor_user_id,
            added_at=created_at,
        )
        for file_id in ids
    )
    session.add_all([part, *members])
    await session.flush()

    usages: tuple[AssemblyUsage, ...] = ()
    if kind == "assembly":
        # The same Revision 1 and live usages Quick Review's assignment
        # mints for an already-existing assembly.
        release, usages = await create_assembly_initial_release(
            session,
            organization_id=organization_id,
            project_id=project_id,
            actor_user_id=actor_user_id,
            assembly=part,
            initial_usages=usage_specs,
            release_id=release_id,
            now=created_at,
            starting_revision=starting_revision,
        )
    else:
        release = baseline_release(
            organization_id=organization_id,
            part_id=part.id,
            actor_user_id=actor_user_id,
            revision_number=starting_revision,
            now=created_at,
        )
        if release_id is not None:
            release.id = release_id
        session.add(release)
        await session.flush()

    if ids:
        await _snapshot_on_release(
            session,
            organization_id=organization_id,
            project_id=project_id,
            part_id=part.id,
            release=release,
            files=[
                RevisionOneFile(
                    file_id=file_id,
                    file_version_id=versions_by_file[file_id].id,
                    role=role_by_file[file_id],
                )
                for file_id in ids
            ],
            content_hashes={
                versions_by_file[file_id].id: str(versions_by_file[file_id].content_hash)
                for file_id in ids
            },
            seq=1,
            note="Part created from current files.",
            actor_user_id=actor_user_id,
            now=created_at,
        )
    if related_files:
        # The node's related files land on its first revision's Check-in, the
        # rows and the Activity line the Related route writes (R336). A node
        # born with related files and no file of its own still needs one for
        # them to hang on, so its first revision takes an empty Check-in: the
        # Create step offers related files whether or not a model is picked
        # (the orchestrator's ruling on the code review, finding 2.12).
        if release.promoted_checkin_id is None:
            await _snapshot_on_release(
                session,
                organization_id=organization_id,
                project_id=project_id,
                part_id=part.id,
                release=release,
                files=[],
                content_hashes={},
                seq=1,
                note="Part created.",
                actor_user_id=actor_user_id,
                now=created_at,
            )
        await _associate_related_files(
            session,
            organization_id=organization_id,
            project_id=project_id,
            part=part,
            checkin_id=_required_checkin(release),
            related=related_files,
            actor_user_id=actor_user_id,
            operation_id=_required_operation(operation_id),
            now=created_at,
        )
    part.current_release_id = release.id
    await session.flush()
    return CreatedDefinitionBaseline(
        part=part,
        release=release,
        members=members,
        usages=usages,
    )


def _required_operation(operation_id: UUID | None) -> UUID:
    """The command's own Operation-ID, which every audit line is keyed to: a
    fresh one per call would defeat the dedupe that makes a retried write
    land once (the code review, finding 3.8). A caller that writes related
    files passes one."""

    if operation_id is None:
        raise PartMembershipRepositoryError("command_invalid")
    return operation_id


def _required_checkin(release: Node) -> UUID:
    """The Check-in the first revision promotes, once it has one."""

    if release.promoted_checkin_id is None:  # pragma: no cover - defence
        raise PartMembershipRepositoryError("command_invalid")
    return release.promoted_checkin_id


@dataclass(frozen=True, slots=True)
class NewRelatedFile:
    """One related file a node is born with (R336): the file version and its
    kind."""

    file_version_id: UUID
    classification: str


async def _associate_related_files(
    session: AsyncSession,
    *,
    organization_id: UUID,
    project_id: UUID,
    part: Part,
    checkin_id: UUID,
    related: Sequence[NewRelatedFile],
    actor_user_id: UUID | None,
    operation_id: UUID,
    now: datetime,
) -> None:
    """The revision's related files, as the Related route writes them: one
    association row each and one Activity line each (R336).

    The same gate as the Related route: the file is a live file of this
    project, and its name is one that may be kept at all (the code review,
    finding 2.4), and one row per file version, which the association's own
    unique index would otherwise answer as a lost write in the middle of the
    create (the re-review, N1). Every door onto this writer asks here: the
    create command, the operations route's own item body, and a replay of
    either.
    """

    versions = {
        version.id: version
        for version in (
            await session.execute(
                select(FileVersion).where(
                    FileVersion.org_id == organization_id,
                    FileVersion.id.in_([row.file_version_id for row in related]),
                )
            )
        ).scalars()
    }
    files = {
        file.id: file
        for file in (
            await session.execute(
                select(ProjectFile).where(
                    ProjectFile.org_id == organization_id,
                    ProjectFile.id.in_([version.file_id for version in versions.values()]),
                )
            )
        ).scalars()
    }
    seen: set[UUID] = set()
    for row in related:
        if row.file_version_id in seen:
            raise PartMembershipRepositoryError(
                "related_file_repeated",
                details={"file_version_id": str(row.file_version_id)},
            )
        seen.add(row.file_version_id)
        version = versions.get(row.file_version_id)
        file = files.get(version.file_id) if version is not None else None
        if version is None or file is None or file.project_id != project_id or file.deleted_at is not None:
            raise PartMembershipRepositoryError("file_not_found")
        if blocked_file_extension(file.name):
            raise PartMembershipRepositoryError(
                "related_file_blocked", details={"file_version_id": str(version.id)}
            )
        association = RelatedFileAssociation(
            org_id=organization_id,
            checkin_id=checkin_id,
            file_version_id=version.id,
            classification=row.classification,
            associated_by=actor_user_id,
            associated_at=now,
            associated_operation_id=operation_id,
        )
        session.add(association)
        await session.flush()
        await append_related_file_associated(
            session,
            project_id=project_id,
            part_id=part.id,
            checkin_id=checkin_id,
            association_id=association.id,
            file_id=file.id,
            file_version_id=version.id,
            file_name=file.name,
            file_type=file.file_type,
            classification=row.classification,
            actor_user_id=actor_user_id,
            operation_id=operation_id,
            event_at=now,
        )


async def associate_related_files(
    session: AsyncSession,
    *,
    organization_id: UUID,
    project_id: UUID,
    part: Part,
    checkin_id: UUID,
    related: Sequence[NewRelatedFile],
    actor_user_id: UUID | None,
    operation_id: UUID,
    now: datetime,
) -> None:
    """The same writer for project create's first-revision check-in (batch
    03, 03h): one association row and one Activity line per related file."""

    await _associate_related_files(
        session,
        organization_id=organization_id,
        project_id=project_id,
        part=part,
        checkin_id=checkin_id,
        related=related,
        actor_user_id=actor_user_id,
        operation_id=operation_id,
        now=now,
    )


@dataclass(frozen=True, slots=True)
class RevisionOneFile:
    """One file of a Revision 1 set: the file, its exact version and its slot."""

    file_id: UUID
    file_version_id: UUID
    role: str


async def _snapshot_on_release(
    session: AsyncSession,
    *,
    organization_id: UUID,
    project_id: UUID,
    part_id: UUID,
    release: Node,
    files: list[RevisionOneFile],
    content_hashes: dict[UUID, str],
    seq: int,
    note: str,
    actor_user_id: UUID,
    now: datetime,
    record_activity: bool = True,
) -> Checkin:
    """Snapshot a file set as a Check-in on the release's own node and promote
    it. A node's birth records the revision and each file; a later Revision 1
    write passes `record_activity=False` and records only what changed."""

    manifest = [
        {
            "file_id": str(item.file_id),
            "file_version_id": str(item.file_version_id),
            "role": item.role,
            "content_hash": content_hashes[item.file_version_id],
        }
        for item in files
    ]
    checkin = Checkin(
        id=uuid4(),
        org_id=organization_id,
        node_id=release.id,
        seq=seq,
        checked_in_by=actor_user_id,
        checked_in_at=now,
        note=note,
        proposed_part_number=None,
        composite_hash=hashlib.sha256(
            json.dumps(
                manifest,
                ensure_ascii=False,
                separators=(",", ":"),
                sort_keys=True,
            ).encode("utf-8")
        ).hexdigest(),
    )
    session.add(checkin)
    await session.flush()
    session.add_all(
        [
            CheckinFile(
                org_id=organization_id,
                checkin_id=checkin.id,
                file_version_id=item.file_version_id,
                role=item.role,
            )
            for item in files
        ]
    )
    release.promoted_checkin_id = checkin.id
    if not record_activity:
        return checkin
    # Revision 1 is a real Check-in: the side card's revision-created and
    # file-added activity appends through the existing audit helper, in the
    # same transaction. The audit helper's dedupe key (source row = the
    # Check-in / the deterministic per-file id) keeps an interrupted-and-retried
    # write at one event set.
    await append_checkin_created(
        session,
        project_id=project_id,
        part_id=part_id,
        checkin_id=checkin.id,
        node_id=release.id,
        seq=checkin.seq,
        actor_user_id=actor_user_id,
        event_at=now,
    )
    for item in files:
        await append_checkin_file_recorded(
            session,
            project_id=project_id,
            part_id=part_id,
            checkin_id=checkin.id,
            file_id=item.file_id,
            file_version_id=item.file_version_id,
            role=item.role,
            actor_user_id=actor_user_id,
            event_at=now,
        )
    return checkin


async def open_revision_one(
    session: AsyncSession,
    *,
    organization_id: UUID,
    part: Part,
    lock: bool = True,
    expected_number: int | None = None,
) -> Node:
    """The node's first revision, locked, while its files may still change:
    the node's current revision is the one it was born at, nothing has been
    released since and no live draft is on the node (R196, R223, R239). The
    first revision is the release with no parent, which is Rev 1 unless the
    node was born at another number (R334); the name keeps the contract's
    word. Anything else is `revision_read_only`. The caller holds the part's
    row, which a draft's start takes too, so the answer stands until the
    caller commits. A removed node's revisions are read only. A caller that
    only asks passes `lock=False`. A caller that names a number in its path
    passes `expected_number`: another revision's number is read only, so a
    write meant for Rev 1 never lands on a node born at Rev 7."""

    if part.deleted_at is not None:
        raise PartMembershipRepositoryError("revision_read_only")
    statement = select(Node).where(
        Node.org_id == organization_id,
        Node.id == part.current_release_id,
        Node.part_id == part.id,
        Node.kind == "release",
    )
    if lock:
        statement = statement.with_for_update()
    release = (await session.execute(statement)).scalar_one_or_none()
    if release is None or release.parent_id is not None:
        raise PartMembershipRepositoryError("revision_read_only")
    if expected_number is not None and release.revision_number != expected_number:
        raise PartMembershipRepositoryError("revision_read_only")
    later = select(Node.id).where(
        Node.org_id == organization_id,
        Node.part_id == part.id,
        Node.kind == "release",
        # A release chained from another: the node has moved past the
        # revision it was born at (R334).
        Node.parent_id.is_not(None),
    )
    drafted = select(Draft.id).where(
        Draft.org_id == organization_id,
        Draft.part_id == part.id,
        Draft.deleted_at.is_(None),
    )
    if (await session.execute(select(later.exists() | drafted.exists()))).scalar_one():
        raise PartMembershipRepositoryError("revision_read_only")
    return release


async def _revision_holders(
    session: AsyncSession, *, organization_id: UUID, file_id: UUID
) -> list[tuple[UUID, UUID]]:
    """Each release that shows this file, among its promoted Check-in's files
    or its live related rows, with its node."""

    in_files = (
        select(Node.id, Node.part_id)
        .join(
            CheckinFile,
            (CheckinFile.org_id == Node.org_id)
            & (CheckinFile.checkin_id == Node.promoted_checkin_id),
        )
        .join(
            FileVersion,
            (FileVersion.org_id == CheckinFile.org_id)
            & (FileVersion.id == CheckinFile.file_version_id),
        )
        .where(
            Node.org_id == organization_id,
            Node.kind == "release",
            FileVersion.file_id == file_id,
        )
    )
    in_related = (
        select(Node.id, Node.part_id)
        .join(
            RelatedFileAssociation,
            (RelatedFileAssociation.org_id == Node.org_id)
            & (RelatedFileAssociation.checkin_id == Node.promoted_checkin_id)
            & RelatedFileAssociation.removed_at.is_(None),
        )
        .join(
            FileVersion,
            (FileVersion.org_id == RelatedFileAssociation.org_id)
            & (FileVersion.id == RelatedFileAssociation.file_version_id),
        )
        .where(
            Node.org_id == organization_id,
            Node.kind == "release",
            FileVersion.file_id == file_id,
        )
    )
    return [
        (release_id, part_id)
        for release_id, part_id in (await session.execute(in_files.union(in_related))).all()
    ]


async def revision_holder_part_ids(
    session: AsyncSession, *, organization_id: UUID, file_id: UUID
) -> list[UUID]:
    """The nodes whose revisions show this file, for a caller that locks them
    before it asks `revision_holding_file`."""
    return sorted(
        {part_id for _release, part_id in await _revision_holders(
            session, organization_id=organization_id, file_id=file_id
        )},
        key=str,
    )


async def revision_holding_file(
    session: AsyncSession, *, organization_id: UUID, file_id: UUID
) -> Literal["frozen", "open"] | None:
    """Which revision shows this file, among its promoted Check-in's files or
    its live related rows: `frozen` when any that shows it takes no file
    change (R28, R74), `open` when only an open Revision 1 does (R223), and
    None when no revision shows it. A removed node's revisions keep its files
    (R159) but hold none, so a file only they show is deleted like any other
    (30-queue B0). The caller holds those nodes' rows, so the answer stands
    until it commits."""

    holders = await _revision_holders(
        session, organization_id=organization_id, file_id=file_id
    )
    held = False
    for release_id, part_id in holders:
        part = (
            await session.execute(
                select(Part).where(Part.org_id == organization_id, Part.id == part_id)
            )
        ).scalar_one()
        if part.deleted_at is not None:
            continue
        held = True
        try:
            open_release = await open_revision_one(
                session, organization_id=organization_id, part=part, lock=False
            )
        except PartMembershipRepositoryError:
            return "frozen"
        if open_release.id != release_id:
            return "frozen"
    return "open" if held else None


async def _live_related_rows(
    session: AsyncSession, *, organization_id: UUID, checkin_id: UUID
) -> list[RelatedFileAssociation]:
    return list(
        (
            await session.execute(
                select(RelatedFileAssociation)
                .where(
                    RelatedFileAssociation.org_id == organization_id,
                    RelatedFileAssociation.checkin_id == checkin_id,
                    RelatedFileAssociation.removed_at.is_(None),
                )
                .order_by(RelatedFileAssociation.associated_at, RelatedFileAssociation.id)
            )
        ).scalars()
    )


async def set_revision_one_files(
    session: AsyncSession,
    *,
    organization_id: UUID,
    project_id: UUID,
    part: Part,
    files: Iterable[RevisionOneFile],
    actor_user_id: UUID,
    note: str = "Revision 1 files set.",
    now: datetime | None = None,
    keep_related: bool = False,
) -> Checkin | None:
    """Give an open Revision 1 its whole file set (10-drafts B6).

    Revision 1 takes file changes while no draft is on its node and no
    Revision 2 exists (R196, R223, R239); anything else answers
    `revision_read_only`. The caller locks the part and passes each file's
    version. The part's members become exactly `files`: each a live file of
    the project, held by no other node. A set with files is snapshotted as a
    new Check-in (seq + 1) on Revision 1's own node, which Revision 1 then
    promotes, and the related rows of the Check-in it promoted before move
    to it with their own provenance. An empty set promotes nothing, since a
    Check-in holds at least one file, so it is refused while related rows
    stand on Revision 1. Earlier Check-ins and every file version stay as
    history, and no file is deleted.

    `keep_related` is for Add later after a failed project import only
    (batch 03, 03g review): the failed model leaves, and when nothing else
    is left the related rows the project was created with move to a new
    Check-in with no files, as a node born with related files alone holds
    them (R336), instead of refusing. Every other caller keeps the refusal.
    """
    wanted = list(files)
    if len({item.file_id for item in wanted}) != len(wanted):
        raise PartMembershipRepositoryError("command_invalid")
    release = await open_revision_one(session, organization_id=organization_id, part=part)
    project_files = {
        file.id: file
        for file in (
            await session.execute(
                select(ProjectFile)
                .where(
                    ProjectFile.org_id == organization_id,
                    ProjectFile.id.in_([item.file_id for item in wanted]),
                )
                .order_by(ProjectFile.id)
                .with_for_update()
            )
        ).scalars()
    }
    if any(
        (file := project_files.get(item.file_id)) is None
        or file.project_id != project_id
        or file.deleted_at is not None
        for item in wanted
    ):
        raise PartMembershipRepositoryError("file_not_found")
    versions = {
        version.id: version
        for version in (
            await session.execute(
                select(FileVersion).where(
                    FileVersion.org_id == organization_id,
                    FileVersion.id.in_([item.file_version_id for item in wanted]),
                )
            )
        ).scalars()
    }
    if any(
        (version := versions.get(item.file_version_id)) is None
        or version.file_id != item.file_id
        or version.content_hash is None
        for item in wanted
    ):
        raise PartMembershipRepositoryError("fileset_incomplete")
    previous = release.promoted_checkin_id
    before = (
        await _promoted_files(session, organization_id=organization_id, checkin_id=previous)
        if previous is not None
        else []
    )
    if {(item.file_id, item.file_version_id, item.role) for item in wanted} == {
        (item.file_id, item.file_version_id, item.role) for item in before
    }:
        # The set Revision 1 already holds: no Check-in and no Activity line.
        return await session.get(Checkin, previous) if previous is not None else None
    related = (
        await _live_related_rows(
            session, organization_id=organization_id, checkin_id=previous
        )
        if previous is not None
        else []
    )
    if not wanted and related and not keep_related:
        raise PartMembershipRepositoryError("related_files_remain")

    created_at = now or datetime.now(UTC)
    roles = {
        member.file_id: member.role
        for member in (
            await session.execute(
                select(PartMember)
                .where(
                    PartMember.org_id == organization_id,
                    PartMember.part_id == part.id,
                )
                .order_by(PartMember.file_id)
            )
        ).scalars()
    }
    arriving = [item.file_id for item in wanted if item.file_id not in roles]
    held = [
        member
        for member in await _live_holders(
            session, organization_id=organization_id, file_ids=arriving
        )
        if member.part_id != part.id
    ]
    if held:
        raise PartMembershipRepositoryError(
            "file_grouped", details={"part_id": str(held[0].part_id)}
        )
    wanted_roles = {item.file_id: item.role for item in wanted}
    # A member leaves when its file leaves the set or changes slot; a changed
    # slot comes back as a new row below.
    leaving = [
        file_id for file_id, role in roles.items() if wanted_roles.get(file_id) != role
    ]
    if leaving:
        await session.execute(
            delete(PartMember).where(
                PartMember.org_id == organization_id,
                PartMember.part_id == part.id,
                PartMember.file_id.in_(leaving),
            )
        )
    for item in wanted:
        if roles.get(item.file_id) == item.role:
            continue
        session.add(
            PartMember(
                org_id=organization_id,
                part_id=part.id,
                file_id=item.file_id,
                role=item.role,
                added_by=actor_user_id,
                added_at=created_at,
            )
        )
    await session.flush()

    if not wanted and not related:
        release.promoted_checkin_id = None
        await session.flush()
        await _record_revision_one_change(
            session,
            project_id=project_id,
            part_id=part.id,
            previous=previous,
            before=before,
            checkin_id=None,
            after=wanted,
            actor_user_id=actor_user_id,
            now=created_at,
        )
        return None
    last_seq = (
        await session.execute(
            select(Checkin.seq)
            .where(Checkin.org_id == organization_id, Checkin.node_id == release.id)
            .order_by(Checkin.seq.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    checkin = await _snapshot_on_release(
        session,
        organization_id=organization_id,
        project_id=project_id,
        part_id=part.id,
        release=release,
        files=sorted(wanted, key=lambda item: str(item.file_id)),
        content_hashes={
            version.id: str(version.content_hash) for version in versions.values()
        },
        seq=(last_seq or 0) + 1,
        note=note,
        actor_user_id=actor_user_id,
        now=created_at,
        record_activity=False,
    )
    await _record_revision_one_change(
        session,
        project_id=project_id,
        part_id=part.id,
        previous=previous,
        before=before,
        checkin_id=checkin.id,
        after=wanted,
        actor_user_id=actor_user_id,
        now=created_at,
    )
    session.add_all(
        [
            RelatedFileAssociation(
                org_id=organization_id,
                checkin_id=checkin.id,
                file_version_id=row.file_version_id,
                classification=row.classification,
                associated_by=row.associated_by,
                associated_at=row.associated_at,
                associated_operation_id=row.associated_operation_id,
            )
            for row in related
        ]
    )
    await session.flush()
    return checkin


async def _promoted_files(
    session: AsyncSession, *, organization_id: UUID, checkin_id: UUID
) -> list[RevisionOneFile]:
    """The files a Check-in holds, each at its exact version and slot."""

    return [
        RevisionOneFile(file_id=file_id, file_version_id=version_id, role=role)
        for file_id, version_id, role in (
            await session.execute(
                select(FileVersion.file_id, CheckinFile.file_version_id, CheckinFile.role)
                .join(
                    FileVersion,
                    (FileVersion.org_id == CheckinFile.org_id)
                    & (FileVersion.id == CheckinFile.file_version_id),
                )
                .where(
                    CheckinFile.org_id == organization_id,
                    CheckinFile.checkin_id == checkin_id,
                )
            )
        ).all()
    ]


async def _record_revision_one_change(
    session: AsyncSession,
    *,
    project_id: UUID,
    part_id: UUID,
    previous: UUID | None,
    before: list[RevisionOneFile],
    checkin_id: UUID | None,
    after: list[RevisionOneFile],
    actor_user_id: UUID,
    now: datetime,
) -> None:
    """One Activity line for each file a Revision 1 write changed and none for
    the files it kept: a file in an empty slot is added, a file taking another's
    slot (or a new version of the same file) is a replacement, and a file that
    leaves is removed, though it stays in the project."""

    held = {item.file_id: item for item in before}
    kept = {item.file_id for item in after}
    leaving = [item for file_id, item in held.items() if file_id not in kept]
    for item in after:
        assert checkin_id is not None
        old = held.get(item.file_id)
        if old is None:
            old = next((gone for gone in leaving if gone.role == item.role), None)
            if old is None:
                await append_checkin_file_recorded(
                    session,
                    project_id=project_id,
                    part_id=part_id,
                    checkin_id=checkin_id,
                    file_id=item.file_id,
                    file_version_id=item.file_version_id,
                    role=item.role,
                    actor_user_id=actor_user_id,
                    event_at=now,
                )
                continue
            leaving.remove(old)
        elif old.file_version_id == item.file_version_id:
            continue
        await append_checkin_file_replaced(
            session,
            project_id=project_id,
            part_id=part_id,
            checkin_id=checkin_id,
            file_id=item.file_id,
            file_version_id=item.file_version_id,
            role=item.role,
            replaced_file_id=old.file_id,
            replaced_file_version_id=old.file_version_id,
            actor_user_id=actor_user_id,
            event_at=now,
        )
    for item in leaving:
        assert previous is not None
        await append_checkin_file_removed(
            session,
            project_id=project_id,
            part_id=part_id,
            checkin_id=previous,
            file_id=item.file_id,
            file_version_id=item.file_version_id,
            role=item.role,
            actor_user_id=actor_user_id,
            event_at=now,
        )


async def _held_files(
    session: AsyncSession, *, organization_id: UUID, part: Part, release: Node
) -> list[RevisionOneFile]:
    """Revision 1's live members, each at the version its promoted Check-in
    holds: a newer version uploaded meanwhile arrives only when it is put."""

    held: dict[UUID, UUID] = {}
    if release.promoted_checkin_id is not None:
        held = {
            file_id: version_id
            for file_id, version_id in (
                await session.execute(
                    select(FileVersion.file_id, CheckinFile.file_version_id)
                    .join(
                        FileVersion,
                        (FileVersion.org_id == CheckinFile.org_id)
                        & (FileVersion.id == CheckinFile.file_version_id),
                    )
                    .where(
                        CheckinFile.org_id == organization_id,
                        CheckinFile.checkin_id == release.promoted_checkin_id,
                    )
                )
            ).all()
        }
    members = (
        await session.execute(
            select(PartMember, ProjectFile.current_version_id)
            .join(
                ProjectFile,
                (ProjectFile.org_id == PartMember.org_id)
                & (ProjectFile.id == PartMember.file_id),
            )
            .where(
                PartMember.org_id == organization_id,
                PartMember.part_id == part.id,
                ProjectFile.deleted_at.is_(None),
            )
            .order_by(PartMember.file_id)
        )
    ).all()
    return [
        RevisionOneFile(
            file_id=member.file_id,
            file_version_id=held.get(member.file_id) or current,
            role=member.role,
        )
        for member, current in members
    ]


async def put_revision_one_file(
    session: AsyncSession,
    *,
    organization_id: UUID,
    part: Part,
    slot: Literal["model", "drawing"],
    file_version_id: UUID,
    actor_user_id: UUID,
    now: datetime | None = None,
    expected_number: int | None = None,
) -> bool:
    """Fill or replace the first revision's model or drawing while it is open (R165,
    R223). The version must be its file's current one and the file must fit
    the slot; the slot's file leaves the set, which keeps every other file at
    the version Revision 1 holds. Answers whether anything changed: putting
    what the slot already holds writes nothing."""

    release = await open_revision_one(
        session, organization_id=organization_id, part=part, expected_number=expected_number
    )
    row = (
        await session.execute(
            select(FileVersion, ProjectFile)
            .join(
                ProjectFile,
                (ProjectFile.org_id == FileVersion.org_id)
                & (ProjectFile.id == FileVersion.file_id),
            )
            .where(FileVersion.org_id == organization_id, FileVersion.id == file_version_id)
        )
    ).one_or_none()
    if row is None or row[1].project_id != part.project_id or row[1].deleted_at is not None:
        raise PartMembershipRepositoryError("file_not_found")
    version, file = row
    if part_file_role_or_none(file.file_type) != slot:
        raise PartMembershipRepositoryError("slot_mismatch")
    if file.current_version_id != version.id:
        raise PartMembershipRepositoryError("fileset_incomplete")
    kept = [
        item
        for item in await _held_files(
            session, organization_id=organization_id, part=part, release=release
        )
        if item.role != slot and item.file_id != file.id
    ]
    before = release.promoted_checkin_id
    await set_revision_one_files(
        session,
        organization_id=organization_id,
        project_id=part.project_id,
        part=part,
        files=[*kept, RevisionOneFile(file_id=file.id, file_version_id=version.id, role=slot)],
        actor_user_id=actor_user_id,
        note=f"Revision 1's {slot} set.",
        now=now,
    )
    return release.promoted_checkin_id != before


async def remove_revision_one_file(
    session: AsyncSession,
    *,
    organization_id: UUID,
    part: Part,
    file_id: UUID,
    actor_user_id: UUID,
    now: datetime | None = None,
    expected_number: int | None = None,
) -> bool:
    """Take a file off an open first revision (R223): its membership goes, the file
    and every version stay. The last one leaves Revision 1 empty. The file
    must be one Revision 1's Check-in holds, as a revision's files are its
    Check-in's, so a removal always changes something."""

    release = await open_revision_one(
        session, organization_id=organization_id, part=part, expected_number=expected_number
    )
    shown = (
        await _promoted_files(
            session, organization_id=organization_id, checkin_id=release.promoted_checkin_id
        )
        if release.promoted_checkin_id is not None
        else []
    )
    if file_id not in {item.file_id for item in shown}:
        raise PartMembershipRepositoryError("revision_file_not_found")
    held = await _held_files(
        session, organization_id=organization_id, part=part, release=release
    )
    before = release.promoted_checkin_id
    await set_revision_one_files(
        session,
        organization_id=organization_id,
        project_id=part.project_id,
        part=part,
        files=[item for item in held if item.file_id != file_id],
        actor_user_id=actor_user_id,
        note="A file left Revision 1.",
        now=now,
    )
    return release.promoted_checkin_id != before


@dataclass(frozen=True, slots=True)
class ReleasedRelatedFile:
    """A related row a release writes on its Check-in: the version it holds,
    its classification, and who added it and when."""

    file_version_id: UUID
    classification: str
    associated_by: UUID
    associated_at: datetime


async def _release_versions(
    session: AsyncSession,
    *,
    organization_id: UUID,
    part: Part,
    files: list[RevisionOneFile],
    related: list[ReleasedRelatedFile],
    lock: bool = True,
) -> dict[UUID, FileVersion]:
    """What a release checks before it writes, and a send before it waits:
    each file is a live file of the node's project, at a complete version of
    itself, held by no other live node; related rows stand only beside a
    file, since they hang on the Check-in. The release locks the files, after
    the part; a send only reads them, as it writes no file row."""

    if len({item.file_id for item in files}) != len(files):
        raise PartMembershipRepositoryError("command_invalid")
    if not files:
        if related:
            raise PartMembershipRepositoryError("related_files_remain")
        return {}
    statement = (
        select(ProjectFile)
        .where(
            ProjectFile.org_id == organization_id,
            ProjectFile.id.in_([item.file_id for item in files]),
        )
        .order_by(ProjectFile.id)
    )
    if lock:
        statement = statement.with_for_update()
    project_files = {file.id: file for file in (await session.execute(statement)).scalars()}
    if any(
        (file := project_files.get(item.file_id)) is None
        or file.project_id != part.project_id
        or file.deleted_at is not None
        for item in files
    ):
        raise PartMembershipRepositoryError("file_not_found")
    versions = {
        version.id: version
        for version in (
            await session.execute(
                select(FileVersion).where(
                    FileVersion.org_id == organization_id,
                    FileVersion.id.in_([item.file_version_id for item in files]),
                )
            )
        ).scalars()
    }
    if any(
        (version := versions.get(item.file_version_id)) is None
        or version.file_id != item.file_id
        or version.content_hash is None
        for item in files
    ):
        raise PartMembershipRepositoryError("fileset_incomplete")
    members = set(
        (
            await session.execute(
                select(PartMember.file_id).where(
                    PartMember.org_id == organization_id, PartMember.part_id == part.id
                )
            )
        ).scalars()
    )
    held = [
        member
        for member in await _live_holders(
            session,
            organization_id=organization_id,
            file_ids=[item.file_id for item in files if item.file_id not in members],
        )
        if member.part_id != part.id
    ]
    if held:
        raise PartMembershipRepositoryError(
            "file_grouped", details={"part_id": str(held[0].part_id)}
        )
    return versions


async def check_release(
    session: AsyncSession,
    *,
    organization_id: UUID,
    part: Part,
    files: list[RevisionOneFile],
    related: list[ReleasedRelatedFile],
) -> None:
    """Refuse now what the release would refuse: a send waits for nobody on
    an ask that could never release (20-uprev B1, B2). A read: the release
    checks again under its locks, since a file can move while the ask waits."""

    await _release_versions(
        session,
        organization_id=organization_id,
        part=part,
        files=files,
        related=related,
        lock=False,
    )


async def release_revision(
    session: AsyncSession,
    *,
    organization_id: UUID,
    part: Part,
    files: list[RevisionOneFile],
    related: list[ReleasedRelatedFile],
    note: str,
    released_by: UUID,
    operation_id: UUID,
    now: datetime,
    revision_number: int | None = None,
) -> Node:
    """Release the node's next revision (20-uprev B2; contract section 4.4):
    the sibling of `set_revision_one_files` on a new release node.

    The caller holds the part's row. The number is `revision_number` (the
    one the up-rev aimed at; numbers may be skipped, batch 03) unless it is
    taken, else the node's highest plus one; it follows the current revision, with `release_reason` checkin
    and `released_by` the one whose answer released it. The part's members
    become exactly `files`: a file that leaves goes, a file new to the node
    arrives with its slot as its role. A set with files is snapshotted as the
    release's own Check-in, which it promotes, with the related rows on it
    (both check-in triggers hold: every file is a member in its role, and the
    Check-in holds every member). An empty set promotes nothing, as an empty
    Revision 1 is (R48). The release is the node's current revision.
    """
    versions = await _release_versions(
        session, organization_id=organization_id, part=part, files=files, related=related
    )
    roles = {
        member.file_id: member.role
        for member in (
            await session.execute(
                select(PartMember)
                .where(PartMember.org_id == organization_id, PartMember.part_id == part.id)
                .order_by(PartMember.file_id)
            )
        ).scalars()
    }
    wanted = {item.file_id: item.role for item in files}
    leaving = [file_id for file_id, role in roles.items() if wanted.get(file_id) != role]
    if leaving:
        await session.execute(
            delete(PartMember).where(
                PartMember.org_id == organization_id,
                PartMember.part_id == part.id,
                PartMember.file_id.in_(leaving),
            )
        )
    session.add_all(
        [
            PartMember(
                org_id=organization_id,
                part_id=part.id,
                file_id=item.file_id,
                role=item.role,
                added_by=released_by,
                added_at=now,
            )
            for item in files
            if roles.get(item.file_id) != item.role
        ]
    )
    await session.flush()
    latest = (
        await session.execute(
            select(func.max(Node.revision_number)).where(
                Node.org_id == organization_id,
                Node.part_id == part.id,
                Node.kind == "release",
            )
        )
    ).scalar_one()
    release = Node(
        id=uuid4(),
        org_id=organization_id,
        part_id=part.id,
        kind="release",
        parent_id=part.current_release_id,
        label=None,
        revision_number=max(revision_number or 0, (latest or 0) + 1),
        release_reason="checkin",
        released_at=now,
        released_by=released_by,
        created_by=released_by,
        created_at=now,
        updated_at=now,
    )
    session.add(release)
    await session.flush()
    if files:
        checkin = await _snapshot_on_release(
            session,
            organization_id=organization_id,
            project_id=part.project_id,
            part_id=part.id,
            release=release,
            files=sorted(files, key=lambda item: str(item.file_id)),
            content_hashes={
                version.id: str(version.content_hash) for version in versions.values()
            },
            seq=1,
            note=note,
            actor_user_id=released_by,
            now=now,
        )
        session.add_all(
            [
                RelatedFileAssociation(
                    org_id=organization_id,
                    checkin_id=checkin.id,
                    file_version_id=row.file_version_id,
                    classification=row.classification,
                    associated_by=row.associated_by,
                    associated_at=row.associated_at,
                    associated_operation_id=operation_id,
                )
                for row in related
            ]
        )
    # Service entry acquired policy/upload/structure before membership/Part locks.
    from app.repositories.structure_captures import capture_structure
    await capture_structure(session, organization_id=organization_id, part=part,
                            release_node_id=release.id, reason="release")
    part.current_release_id = release.id
    part.updated_at = now
    # Every release reads in Activity, one with no files too (R48).
    await append_revision_released(
        session,
        project_id=part.project_id,
        part_id=part.id,
        release_node_id=release.id,
        revision_number=release.revision_number or 0,
        actor_user_id=released_by,
        event_at=now,
    )
    await session.flush()
    return release


async def revision_one_files(
    session: AsyncSession, *, organization_id: UUID, part: Part
) -> dict[str, object]:
    """Revision 1's files as its promoted Check-in holds them, model first; a
    file deleted from the project is not among them, as it is not among the
    files the next write keeps."""

    release = (
        await session.execute(
            select(Node).where(
                Node.org_id == organization_id,
                Node.id == part.current_release_id,
                Node.part_id == part.id,
            )
        )
    ).scalar_one()
    files: list[dict[str, object]] = []
    if release.promoted_checkin_id is not None:
        files = [
            {
                "file_id": file.id,
                "file_version_id": version.id,
                "slot": role,
                "file_name": file.name,
                "file_type": file.file_type,
                "version_number": version.version_number,
            }
            for role, version, file in (
                await session.execute(
                    select(CheckinFile.role, FileVersion, ProjectFile)
                    .join(
                        FileVersion,
                        (FileVersion.org_id == CheckinFile.org_id)
                        & (FileVersion.id == CheckinFile.file_version_id),
                    )
                    .join(
                        ProjectFile,
                        (ProjectFile.org_id == FileVersion.org_id)
                        & (ProjectFile.id == FileVersion.file_id),
                    )
                    .where(
                        CheckinFile.org_id == organization_id,
                        CheckinFile.checkin_id == release.promoted_checkin_id,
                        ProjectFile.deleted_at.is_(None),
                    )
                )
            ).all()
        ]
        files.sort(key=lambda item: (item["slot"] != "model", str(item["file_name"]).casefold()))
    return {
        "part_id": part.id,
        "release_node_id": release.id,
        "promoted_checkin_id": release.promoted_checkin_id,
        "files": files,
    }
