"""Drafts: the rows behind the draft commands and reads (10-drafts; contract section 4.3).

A draft belongs to one node and starts from a picked released revision, its
base, with no files; it holds the files uploaded in it by reference and
changes no revision (principle 1, R39, R105; batch 03, 8 Oct: nothing comes
from the base).

Every write takes the node's `parts` row, then the `drafts` or `uprev_requests`
row, `for update`, and reads the state again under the locks. `delete_draft`
and `withdraw_request` are the one state change behind DELETE /drafts/{id},
removing a node at its last place (12-structure B3), the withdraw route
(20-uprev B4) and removing a member (20-uprev B6).
"""

from __future__ import annotations

import re
from collections.abc import Collection, Iterable, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5

from sqlalchemy import delete, func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.collaboration import Task, Thread
from app.models.drafts import Draft, DraftFile, UprevApprover, UprevRequest
from app.models.files import (
    Checkin,
    CheckinFile,
    FileVersion,
    Node,
    Part,
    ProjectFile,
    RelatedFileAssociation,
)
from app.models.tenancy import OrganizationMember, Profile
from app.operations.part_fileset import part_file_role_or_none
from app.repositories.activity import append_uprev_withdrawn
from app.services.draft_events import (
    append_draft_changed,
    append_queue_changed,
    append_uprev_changed,
)


# An issue still counts as open until it is resolved or closed (R72).
_OPEN_THREAD_STATUSES = ("open", "in_progress")
_TRAILING_STOPS = re.compile(r"[.\s]+$")
# `drafts_target_revision_number_range`'s upper bound, the create windows' too.
_MAX_TARGET = 9999


class DraftRepositoryError(RuntimeError):
    def __init__(
        self, code: str, *, status: int = 409, details: dict[str, object] | None = None
    ) -> None:
        super().__init__(code)
        self.code = code
        self.status = status
        self.details = details or {}


@dataclass(frozen=True, slots=True)
class DeletedDraft:
    draft: Draft
    withdrawn_request_id: UUID | None


async def load_part(
    session: AsyncSession,
    *,
    organization_id: UUID,
    part_id: UUID,
    lock: bool = False,
    include_deleted: bool = False,
) -> Part | None:
    """The node's row, live only unless `include_deleted`: the internals take a
    tombstoned node's row, since removing a node at its last place tombstones it
    before its asks and drafts go (12-structure B3); the routes never do."""

    statement = select(Part).where(Part.org_id == organization_id, Part.id == part_id)
    if not include_deleted:
        statement = statement.where(Part.deleted_at.is_(None))
    if lock:
        statement = statement.with_for_update().execution_options(populate_existing=True)
    return (await session.execute(statement)).scalar_one_or_none()


async def load_draft(
    session: AsyncSession,
    *,
    organization_id: UUID,
    draft_id: UUID,
    lock: bool = False,
    include_deleted: bool = False,
) -> Draft | None:
    statement = select(Draft).where(Draft.org_id == organization_id, Draft.id == draft_id)
    if not include_deleted:
        statement = statement.where(Draft.deleted_at.is_(None))
    if lock:
        statement = statement.with_for_update().execution_options(populate_existing=True)
    return (await session.execute(statement)).scalar_one_or_none()


async def lock_draft_for_write(
    session: AsyncSession,
    *,
    organization_id: UUID,
    draft_id: UUID,
    include_deleted_part: bool = False,
) -> tuple[Part, Draft]:
    """The node's `parts` row, then the draft's row, each `for update`."""

    draft = await load_draft(session, organization_id=organization_id, draft_id=draft_id)
    if draft is None:
        raise DraftRepositoryError("draft_not_found", status=404)
    part = await load_part(
        session,
        organization_id=organization_id,
        part_id=draft.part_id,
        lock=True,
        include_deleted=include_deleted_part,
    )
    locked = await load_draft(
        session, organization_id=organization_id, draft_id=draft_id, lock=True
    )
    if part is None or locked is None:
        raise DraftRepositoryError("draft_not_found", status=404)
    return part, locked


async def share_memberships(
    session: AsyncSession, *, organization_id: UUID, user_ids: Collection[UUID]
) -> set[UUID]:
    """The org members among `user_ids`, their rows read `for share` before
    any node's row: a person's removal takes their row `for update` first, so
    a draft start or a send that relies on them waits for it, or it waits for
    them, and no ask is left waiting on someone no longer in the org (the
    20-uprev G2 review). An Issue's restore and its reopen take the Issue's
    row first and then these, safely: an archived or closed Issue holds no
    open task, so a removal never takes that row."""

    if not user_ids:
        return set()
    return set(
        (
            await session.execute(
                select(OrganizationMember.user_id)
                .where(
                    OrganizationMember.org_id == organization_id,
                    OrganizationMember.user_id.in_(sorted(set(user_ids), key=str)),
                )
                .order_by(OrganizationMember.user_id)
                .with_for_update(read=True)
            )
        ).scalars()
    )


def require_open(draft: Draft) -> None:
    """Files and the name lock while the draft is in review (R29)."""

    if draft.state == "in_review":
        raise DraftRepositoryError("draft_in_review")


async def _current_release(
    session: AsyncSession, *, organization_id: UUID, part: Part
) -> Node | None:
    if part.current_release_id is None:
        return None
    return (
        await session.execute(
            select(Node).where(
                Node.org_id == organization_id,
                Node.id == part.current_release_id,
                Node.part_id == part.id,
                Node.kind == "release",
            )
        )
    ).scalar_one_or_none()


async def _holds_a_model(
    session: AsyncSession, *, organization_id: UUID, release: Node
) -> bool:
    if release.promoted_checkin_id is None:
        return False
    return (
        await session.execute(
            select(CheckinFile.file_version_id)
            .where(
                CheckinFile.org_id == organization_id,
                CheckinFile.checkin_id == release.promoted_checkin_id,
                CheckinFile.role == "model",
            )
            .limit(1)
        )
    ).scalar_one_or_none() is not None


async def _base_release(
    session: AsyncSession, *, organization_id: UUID, part: Part, release_node_id: UUID
) -> Node | None:
    """One of the node's released revisions, the base a draft starts from
    (batch 03): a `change` node, another node's revision or an unknown id is
    none."""

    return (
        await session.execute(
            select(Node).where(
                Node.org_id == organization_id,
                Node.id == release_node_id,
                Node.part_id == part.id,
                Node.kind == "release",
                Node.revision_number.is_not(None),
            )
        )
    ).scalar_one_or_none()


async def _latest_number(session: AsyncSession, *, organization_id: UUID, part: Part) -> int:
    """The node's highest released revision number, 0 with none."""

    return int(
        (
            await session.execute(
                select(func.max(Node.revision_number)).where(
                    Node.org_id == organization_id,
                    Node.part_id == part.id,
                    Node.kind == "release",
                )
            )
        ).scalar_one()
        or 0
    )


def effective_target(stored: int | None, latest: int) -> int:
    """The number a live draft (or its ask) releases at: the one it aims at,
    else the next free one when someone took it meanwhile; a draft opened
    before batch 03 aims at nothing and reads the latest plus one. The one
    rule the summaries, the send, the release and the Queue read."""

    return max(stored, latest + 1) if stored is not None else latest + 1


async def start_draft(
    session: AsyncSession,
    *,
    organization_id: UUID,
    part: Part,
    actor_user_id: UUID,
    now: datetime,
    from_release_node_id: UUID | None = None,
    to_revision: int | None = None,
    name: str | None = None,
) -> Draft:
    """A draft from a picked base revision, aiming at a chosen number, with
    no files (batch 03, Jimmy 7 and 8 Oct): nothing comes from the base, which
    is the draft's parent only.

    The base is any released revision of the node, the current one when none
    is named. The number is above the node's latest released number and may
    skip numbers; one at or below it is `target_taken`, with the latest and
    the next free number. Two drafts may aim at one number: the first to
    commit takes it and the other moves on. The caller holds the part's row,
    so the latest cannot move under the check.

    A part waits for its first revision's model; a component or the master
    does not (R239, R262). The first revision is the release with no parent,
    whatever its number: a node born at Rev 7 waits for Rev 7's model (R334).
    The gate reads the current revision, not the base. A node with no
    revision at all has nothing to start from.
    """
    release = await _current_release(session, organization_id=organization_id, part=part)
    if release is None:
        raise DraftRepositoryError("no_revision", status=422)
    base = release
    if from_release_node_id is not None and from_release_node_id != release.id:
        picked = await _base_release(
            session,
            organization_id=organization_id,
            part=part,
            release_node_id=from_release_node_id,
        )
        if picked is None:
            raise DraftRepositoryError("base_revision_invalid", status=422)
        base = picked
    if (
        part.kind == "part"
        and release.parent_id is None
        and not await _holds_a_model(session, organization_id=organization_id, release=release)
    ):
        raise DraftRepositoryError("rev1_empty")
    latest = await _latest_number(session, organization_id=organization_id, part=part)
    if to_revision is not None and to_revision <= latest:
        raise DraftRepositoryError(
            "target_taken", details={"latest": latest, "next": latest + 1}
        )
    draft = Draft(
        id=uuid4(),
        org_id=organization_id,
        project_id=part.project_id,
        part_id=part.id,
        from_release_node_id=base.id,
        name=name,
        state="open",
        # The latest plus one past the database's bound reads as an older
        # draft would: the latest plus one at every read.
        target_revision_number=(
            to_revision
            if to_revision is not None
            else (latest + 1 if latest + 1 <= _MAX_TARGET else None)
        ),
        created_by=actor_user_id,
        created_at=now,
        updated_at=now,
    )
    session.add(draft)
    await session.flush()
    return draft


async def rename_draft(
    session: AsyncSession, *, draft: Draft, name: str | None, now: datetime
) -> None:
    require_open(draft)
    draft.name = name
    draft.updated_at = now
    await session.flush()


async def put_draft_file(
    session: AsyncSession,
    *,
    organization_id: UUID,
    draft: Draft,
    slot: str,
    file_version_id: UUID,
    replaced_line: str | None,
    classification: str | None = None,
    actor_user_id: UUID,
    now: datetime,
) -> DraftFile:
    """Replace the draft's model or drawing, or add a related row (R37, R186).

    The version is referenced: no `part_members` row is written here, the
    release writes them (20-uprev). A related row keeps the kind it was given
    (R336); with none, the release falls back to the from-revision's kind.
    """
    require_open(draft)
    # Shared, after the node's row: a file deletion holds the file's row
    # while it judges the drafts holding it, so a put never lands a file on
    # a draft as it goes.
    file = (
        await session.execute(
            select(ProjectFile)
            .join(
                FileVersion,
                (FileVersion.org_id == ProjectFile.org_id)
                & (FileVersion.file_id == ProjectFile.id),
            )
            .where(
                FileVersion.org_id == organization_id,
                FileVersion.id == file_version_id,
            )
            .with_for_update(read=True, of=ProjectFile)
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    if file is None or file.project_id != draft.project_id or file.deleted_at is not None:
        raise DraftRepositoryError("file_not_found", status=404)
    if slot != "related" and part_file_role_or_none(file.file_type) != slot:
        raise DraftRepositoryError("slot_mismatch", status=422)
    row: DraftFile | None = None
    if slot != "related":
        row = (
            await session.execute(
                select(DraftFile)
                .where(
                    DraftFile.org_id == organization_id,
                    DraftFile.draft_id == draft.id,
                    DraftFile.slot == slot,
                )
                .with_for_update()
            )
        ).scalar_one_or_none()
    if row is None:
        row = DraftFile(
            org_id=organization_id,
            draft_id=draft.id,
            slot=slot,
            file_version_id=file_version_id,
            added_by=actor_user_id,
            added_at=now,
            replaced_line=replaced_line if slot != "related" else None,
            classification=classification if slot == "related" else None,
        )
        session.add(row)
    else:
        row.file_version_id = file_version_id
        row.replaced_line = replaced_line
        row.added_by = actor_user_id
        row.added_at = now
    draft.updated_at = now
    await session.flush()
    return row


async def delete_draft_file(
    session: AsyncSession,
    *,
    organization_id: UUID,
    draft: Draft,
    row_id: UUID,
    now: datetime,
) -> None:
    """Take one file row off the draft; the file version stays (R72, R164)."""

    require_open(draft)
    deleted = (
        await session.execute(
            delete(DraftFile)
            .where(
                DraftFile.org_id == organization_id,
                DraftFile.draft_id == draft.id,
                DraftFile.id == row_id,
            )
            .returning(DraftFile.id)
        )
    ).scalar_one_or_none()
    if deleted is None:
        raise DraftRepositoryError("draft_file_not_found", status=404)
    draft.updated_at = now
    await session.flush()


async def delete_draft(
    session: AsyncSession,
    *,
    organization_id: UUID,
    draft_id: UUID,
    by: UUID,
    reason: str = "draft_deleted",
    now: datetime | None = None,
    operation_id: UUID | None = None,
    quiet: Collection[UUID] = (),
) -> DeletedDraft:
    """Delete a draft: its pending ask is withdrawn first (R155), its file rows
    go and every file version stays (R30, R72).

    The draft row is kept as a tombstone, so History can still name a release's
    draft; `draft.changed.v1` reports the deletion under the command's
    `operation_id`, or one derived from the draft for a caller with none, and
    a draft whose last ask was sent back takes that "Sent back" row off its
    sender's Queue (R241). The node may already be tombstoned (a remove at its
    last place). Nobody in `quiet` hears of it on their Queue: a person being
    removed from the org (20-uprev B6).
    """
    at = now or datetime.now(UTC)
    part, draft = await lock_draft_for_write(
        session, organization_id=organization_id, draft_id=draft_id, include_deleted_part=True
    )
    deleted = operation_id or uuid5(NAMESPACE_URL, f"kyumi:draft-deleted:{draft.id}")
    withdrawn: UUID | None = None
    earlier = await sent_back_ask(
        session, organization_id=organization_id, part_id=part.id, draft_id=draft.id
    )
    if draft.state == "in_review":
        pending = (
            await session.execute(
                select(UprevRequest.id).where(
                    UprevRequest.org_id == organization_id,
                    UprevRequest.draft_id == draft.id,
                    UprevRequest.state == "pending",
                )
            )
        ).scalar_one_or_none()
        if pending is not None:
            withdrawn = (
                await withdraw_request(
                    session,
                    organization_id=organization_id,
                    request_id=pending,
                    by=by,
                    reason=reason,
                    now=at,
                    operation_id=operation_id,
                    quiet=quiet,
                )
            ).id
    await session.execute(
        delete(DraftFile).where(
            DraftFile.org_id == organization_id, DraftFile.draft_id == draft.id
        )
    )
    draft.state = "open"
    draft.deleted_at = at
    draft.deleted_by = by
    await session.flush()
    await append_draft_changed(
        session,
        org_id=organization_id,
        project_id=draft.project_id,
        part_id=draft.part_id,
        draft_id=draft.id,
        kind="deleted",
        actor_user_id=by,
        operation_id=deleted,
    )
    if earlier is not None and earlier.sent_by not in quiet:
        # The sender's "Sent back" row goes with the draft (R241).
        await append_queue_changed(
            session,
            org_id=organization_id,
            user_ids=[earlier.sent_by],
            request_id=earlier.id,
            kind="draft_deleted",
            actor_user_id=by,
            operation_id=deleted,
        )
    return DeletedDraft(draft=draft, withdrawn_request_id=withdrawn)


async def sent_back_ask(
    session: AsyncSession, *, organization_id: UUID, part_id: UUID, draft_id: UUID
) -> UprevRequest | None:
    """The draft's last ask when it was sent back: its sender's Queue keeps
    one "Sent back" row until the draft is sent again, deleted or released
    (R241). Read through the node, which `uprev_requests_part_idx` serves."""

    last = (
        await session.execute(
            select(UprevRequest)
            .where(
                UprevRequest.org_id == organization_id,
                UprevRequest.part_id == part_id,
                UprevRequest.draft_id == draft_id,
            )
            .order_by(UprevRequest.sent_at.desc(), UprevRequest.id.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    return last if last is not None and last.state == "sent_back" else None


async def draft_holder_part_ids(
    session: AsyncSession, *, organization_id: UUID, file_id: UUID
) -> list[UUID]:
    """The nodes whose live drafts hold any version of this file, in any
    slot, open or in review: a file deletion locks them, in its one order,
    and refuses while any holds it (`file_on_draft`)."""

    return sorted(
        set(
            (
                await session.execute(
                    select(Draft.part_id)
                    .join(
                        DraftFile,
                        (DraftFile.org_id == Draft.org_id) & (DraftFile.draft_id == Draft.id),
                    )
                    .join(
                        FileVersion,
                        (FileVersion.org_id == DraftFile.org_id)
                        & (FileVersion.id == DraftFile.file_version_id),
                    )
                    .where(
                        Draft.org_id == organization_id,
                        Draft.deleted_at.is_(None),
                        FileVersion.file_id == file_id,
                    )
                )
            ).scalars()
        ),
        key=str,
    )


async def lock_request(
    session: AsyncSession, *, organization_id: UUID, request_id: UUID
) -> tuple[Part, UprevRequest]:
    """The node's `parts` row, then the ask's, each `for update`, before any
    answer is read: withdraw, approve and send back all take them in this
    order (reviews/spec-verify-risk.md finding 25). The node may already be
    tombstoned (a remove at its last place); a row gone altogether is 404."""

    request = (
        await session.execute(
            select(UprevRequest).where(
                UprevRequest.org_id == organization_id, UprevRequest.id == request_id
            )
        )
    ).scalar_one_or_none()
    if request is None:
        raise DraftRepositoryError("request_not_found", status=404)
    part = await load_part(
        session,
        organization_id=organization_id,
        part_id=request.part_id,
        lock=True,
        include_deleted=True,
    )
    if part is None:
        raise DraftRepositoryError("part_not_found", status=404)
    locked = (
        await session.execute(
            select(UprevRequest)
            .where(UprevRequest.org_id == organization_id, UprevRequest.id == request_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    # Membership removal may revoke visibility while the Part lock is awaited.
    if locked is None:
        raise DraftRepositoryError("request_not_found", status=404)
    return part, locked


async def ask_ended(
    session: AsyncSession, request: UprevRequest, code: str = "ask_ended"
) -> DraftRepositoryError:
    """The refusal of a command on an ask no longer pending, carrying what the
    Review window's sentence needs: how it ended, who ended it and when, and
    the revision it released (R248; contract section 6). `already_released`
    is a send back that came after the release (R266)."""

    names = await _names(session, {request.closed_by} if request.closed_by else set())
    return DraftRepositoryError(
        code,
        details={
            "state": request.state,
            "closed_by": str(request.closed_by) if request.closed_by else None,
            "closed_by_name": names.get(request.closed_by) if request.closed_by else None,
            "closed_at": request.closed_at.isoformat() if request.closed_at else None,
            "released_revision": (
                request.target_revision_number if request.state == "approved" else None
            ),
        },
    )


async def withdraw_request(
    session: AsyncSession,
    *,
    organization_id: UUID,
    request_id: UUID,
    by: UUID,
    reason: str,
    now: datetime | None = None,
    operation_id: UUID | None = None,
    quiet: Collection[UUID] = (),
) -> UprevRequest:
    """End a pending ask as withdrawn, by anyone in the org (R10, R79, R113, R156).

    A withdrawn ask is not History (R158): the approvers' rows stay as they
    were, with no answer written, and the draft is open again. One Activity
    line, one `uprev.changed.v1` and one `draft.changed.v1` report it, and a
    `queue.changed.v1` to each approver still waiting and the sender but those in `quiet`
    (a person being removed), under the command's `operation_id` or one
    derived from the ask. An ask no longer pending answers `ask_ended` with
    how it ended.
    """
    at = now or datetime.now(UTC)
    _part, request = await lock_request(
        session, organization_id=organization_id, request_id=request_id
    )
    if request.state != "pending":
        raise await ask_ended(session, request)
    draft = (
        await session.execute(
            select(Draft)
            .where(Draft.org_id == organization_id, Draft.id == request.draft_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one()
    request.state = "withdrawn"
    request.closed_at = at
    request.closed_by = by
    if draft.state == "in_review":
        draft.state = "open"
        draft.updated_at = at
    await session.flush()
    await append_uprev_withdrawn(
        session,
        project_id=request.project_id,
        part_id=request.part_id,
        draft_id=draft.id,
        request_id=request.id,
        actor_user_id=by,
        reason=reason,
        event_at=at,
    )
    withdrawn = operation_id or uuid5(NAMESPACE_URL, f"kyumi:uprev-withdrawn:{request.id}")
    await append_uprev_changed(
        session,
        org_id=organization_id,
        project_id=request.project_id,
        part_id=request.part_id,
        request_id=request.id,
        kind="withdrawn",
        actor_user_id=by,
        operation_id=withdrawn,
    )
    await append_draft_changed(
        session,
        org_id=organization_id,
        project_id=request.project_id,
        part_id=request.part_id,
        draft_id=draft.id,
        kind="withdrawn",
        actor_user_id=by,
        operation_id=withdrawn,
    )
    # The rows of the approvers still waiting vanish, and the sender's with
    # them; an approver who answered holds none (contract section 5; 30-queue
    # B4).
    approvers = (
        await session.execute(
            select(UprevApprover.user_id).where(
                UprevApprover.org_id == organization_id,
                UprevApprover.request_id == request.id,
                UprevApprover.answer.is_(None),
            )
        )
    ).scalars()
    await append_queue_changed(
        session,
        org_id=organization_id,
        user_ids=[user_id for user_id in [*approvers, request.sent_by] if user_id not in quiet],
        request_id=request.id,
        kind="withdrawn",
        actor_user_id=by,
        operation_id=withdrawn,
    )
    return request


# ---------------------------------------------------------------------------
# Reads
# ---------------------------------------------------------------------------


async def _names(session: AsyncSession, user_ids: set[UUID]) -> dict[UUID, str]:
    """Each person's profile name; a blank one is no name, so it reads null."""

    if not user_ids:
        return {}
    return {
        user_id: name.strip()
        for user_id, name in (
            await session.execute(
                select(Profile.id, Profile.full_name).where(Profile.id.in_(sorted(user_ids, key=str)))
            )
        ).all()
        if name and name.strip()
    }


async def carried_related_rows(
    session: AsyncSession, *, organization_id: UUID, drafts: Iterable[Draft]
) -> set[tuple[UUID, UUID]]:
    """The related rows "Bring files from Rev n" carried, as (draft id, file
    version id): on a draft opened before batch 03 (no number of its own), a
    related row whose file version is a live related row of the draft's base
    (the test the start used). The commit drops them (Jimmy 8 Oct, 3B), so
    the draft read neither lists nor counts them; the release reads the same
    test. A draft started since carries nothing."""

    old = sorted(
        {draft.id for draft in drafts if draft.target_revision_number is None}, key=str
    )
    if not old:
        return set()
    return {
        (draft_id, version_id)
        for draft_id, version_id in (
            await session.execute(
                select(DraftFile.draft_id, DraftFile.file_version_id)
                .join(
                    Draft,
                    (Draft.org_id == DraftFile.org_id) & (Draft.id == DraftFile.draft_id),
                )
                .join(
                    Node,
                    (Node.org_id == Draft.org_id) & (Node.id == Draft.from_release_node_id),
                )
                .join(
                    RelatedFileAssociation,
                    (RelatedFileAssociation.org_id == Node.org_id)
                    & (RelatedFileAssociation.checkin_id == Node.promoted_checkin_id)
                    & (RelatedFileAssociation.file_version_id == DraftFile.file_version_id),
                )
                .where(
                    DraftFile.org_id == organization_id,
                    DraftFile.draft_id.in_(old),
                    DraftFile.slot == "related",
                    RelatedFileAssociation.removed_at.is_(None),
                )
            )
        ).all()
    }


async def _file_counts(
    session: AsyncSession, *, organization_id: UUID, drafts: list[Draft]
) -> dict[UUID, int]:
    """Each draft's file rows, less the related rows an old draft carried
    (`carried_related_rows`), which its commit drops."""

    if not drafts:
        return {}
    carried = await carried_related_rows(session, organization_id=organization_id, drafts=drafts)
    counts: dict[UUID, int] = {}
    for draft_id, slot, version_id in (
        await session.execute(
            select(DraftFile.draft_id, DraftFile.slot, DraftFile.file_version_id).where(
                DraftFile.org_id == organization_id,
                DraftFile.draft_id.in_([draft.id for draft in drafts]),
            )
        )
    ).all():
        if slot == "related" and (draft_id, version_id) in carried:
            continue
        counts[draft_id] = counts.get(draft_id, 0) + 1
    return counts


async def _live_drafts(
    session: AsyncSession, *, organization_id: UUID, part_id: UUID
) -> list[tuple[Draft, int]]:
    """The node's live drafts newest first, each with its from-revision's number."""

    return [
        (draft, from_revision)
        for draft, from_revision in (
            await session.execute(
                select(Draft, Node.revision_number)
                .join(
                    Node,
                    (Node.org_id == Draft.org_id) & (Node.id == Draft.from_release_node_id),
                )
                .where(
                    Draft.org_id == organization_id,
                    Draft.part_id == part_id,
                    Draft.deleted_at.is_(None),
                )
                .order_by(Draft.created_at.desc(), Draft.id)
            )
        ).all()
    ]


def _to_revision(draft: Draft, live: list[tuple[Draft, int]], latest: int) -> int | None:
    """The number the draft releases at. A draft started with a number
    (batch 03) always reads its effective number, so a moved line reads
    "2 › 4". A draft opened before it aims at nothing: the node's one live
    draft goes to the revision after the latest, and with more than one live
    draft on the node such a row reads "next" (R40, R41; 8 Oct 3B). A deleted
    draft goes nowhere."""

    if draft.deleted_at is not None:
        return None
    if draft.target_revision_number is not None:
        return effective_target(draft.target_revision_number, latest)
    if len(live) != 1:
        return None
    return latest + 1


def draft_aim(draft: Draft, from_revision: int) -> int:
    """The number a draft aims at, for its line-moved read: the one it was
    started with, else (opened before batch 03) the one after its base."""

    if draft.target_revision_number is not None:
        return draft.target_revision_number
    return from_revision + 1


async def _latest_releases(
    session: AsyncSession, *, organization_id: UUID, part_ids: Collection[UUID]
) -> dict[UUID, Node]:
    """Each node's latest released revision."""

    latest: dict[UUID, Node] = {}
    for release in (
        await session.execute(
            select(Node).where(
                Node.org_id == organization_id,
                Node.part_id.in_(list(part_ids)),
                Node.kind == "release",
                Node.revision_number.is_not(None),
            )
        )
    ).scalars():
        held = latest.get(release.part_id)
        if held is None or (release.revision_number or 0) > (held.revision_number or 0):
            latest[release.part_id] = release
    return latest


def _line_moved(
    aim: int, latest: Node | None, names: Mapping[UUID, str]
) -> dict[str, object] | None:
    """Someone released the number a draft or an ask aims at, or above: it now
    goes further (R151). `aim` is the draft's (`draft_aim`) or the ask's
    stored number, so a draft based on an older revision does not read moved
    from its first second. One shape wherever it is read, the releaser named
    ("Alex released Rev 3 on Thursday"); `names` holds the releaser's."""

    number = latest.revision_number if latest is not None else None
    if latest is None or number is None or number < aim:
        return None
    return {
        "to_revision": number + 1,
        "released_revision": number,
        "released_by": latest.released_by,
        "released_by_name": names.get(latest.released_by) if latest.released_by else None,
        "released_at": latest.released_at or latest.created_at,
    }


def _summary(
    draft: Draft,
    from_revision: int,
    live: list[tuple[Draft, int]],
    latest: Node | None,
    *,
    names: Mapping[UUID, str],
    file_count: int,
    sent_back: Mapping[UUID, UUID],
) -> dict[str, object]:
    return {
        "id": draft.id,
        "name": draft.name,
        "from_revision": from_revision,
        "to_revision": _to_revision(
            draft, live, (latest.revision_number or 0) if latest is not None else 0
        ),
        "started_by": draft.created_by,
        "started_by_name": names.get(draft.created_by),
        "started_at": draft.created_at,
        "state": draft.state,
        "file_count": file_count,
        "line_moved": _line_moved(draft_aim(draft, from_revision), latest, names),
        # The Sent back window's door: the draft's last ask, while it stands
        # sent back (R241).
        "sent_back_request_id": sent_back.get(draft.id),
    }


def _releasers(latest: Mapping[UUID, Node]) -> set[UUID]:
    return {release.released_by for release in latest.values() if release.released_by}


async def _sent_back_asks(
    session: AsyncSession,
    *,
    organization_id: UUID,
    part_ids: Collection[UUID],
    draft_ids: Collection[UUID],
) -> dict[UUID, UUID]:
    """Each draft's last ask, where it stands sent back: the draft's own
    "Sent back" row until it is sent again, deleted or released (R241), read
    for many drafts at once through the nodes' index."""

    if not draft_ids:
        return {}
    return {
        draft_id: request_id
        for draft_id, request_id, state in (
            await session.execute(
                select(UprevRequest.draft_id, UprevRequest.id, UprevRequest.state)
                .where(
                    UprevRequest.org_id == organization_id,
                    UprevRequest.part_id.in_(list(part_ids)),
                    UprevRequest.draft_id.in_(list(draft_ids)),
                )
                .distinct(UprevRequest.draft_id)
                .order_by(
                    UprevRequest.draft_id, UprevRequest.sent_at.desc(), UprevRequest.id.desc()
                )
            )
        ).all()
        if state == "sent_back"
    }


async def node_draft_summaries(
    session: AsyncSession, *, organization_id: UUID, part_ids: Collection[UUID]
) -> dict[UUID, list[dict[str, object]]]:
    """Each named node's live drafts, newest first, in a fixed number of reads:
    the revisions read and the structure read list the same summary (R39, R40,
    R41; contract sections 4.1 and 4.2)."""

    if not part_ids:
        return {}
    rows = (
        await session.execute(
            select(Draft, Node.revision_number)
            .join(
                Node,
                (Node.org_id == Draft.org_id) & (Node.id == Draft.from_release_node_id),
            )
            .where(
                Draft.org_id == organization_id,
                Draft.part_id.in_(list(part_ids)),
                Draft.deleted_at.is_(None),
            )
            .order_by(Draft.part_id, Draft.created_at.desc(), Draft.id)
        )
    ).all()
    if not rows:
        return {}
    by_part: dict[UUID, list[tuple[Draft, int]]] = {}
    for draft, from_revision in rows:
        by_part.setdefault(draft.part_id, []).append((draft, from_revision))
    latest = await _latest_releases(session, organization_id=organization_id, part_ids=by_part)
    names = await _names(
        session, {draft.created_by for draft, _from in rows} | _releasers(latest)
    )
    draft_ids = [draft.id for draft, _from in rows]
    counts = await _file_counts(
        session, organization_id=organization_id, drafts=[draft for draft, _from in rows]
    )
    sent_back = await _sent_back_asks(
        session, organization_id=organization_id, part_ids=by_part, draft_ids=draft_ids
    )
    return {
        part_id: [
            _summary(
                draft,
                from_revision,
                live,
                latest.get(part_id),
                names=names,
                file_count=counts.get(draft.id, 0),
                sent_back=sent_back,
            )
            for draft, from_revision in live
        ]
        for part_id, live in by_part.items()
    }


async def draft_summaries(
    session: AsyncSession, *, organization_id: UUID, part_id: UUID
) -> list[dict[str, object]]:
    """The node's live drafts, newest first (R39, R40, R41)."""

    return (
        await node_draft_summaries(session, organization_id=organization_id, part_ids=[part_id])
    ).get(part_id, [])


async def draft_summary(
    session: AsyncSession, *, organization_id: UUID, draft_id: UUID
) -> dict[str, object]:
    """One draft's summary, a deleted draft's too: 20-uprev reads a released
    draft's record."""

    row = (
        await session.execute(
            select(Draft, Node.revision_number)
            .join(
                Node,
                (Node.org_id == Draft.org_id) & (Node.id == Draft.from_release_node_id),
            )
            .where(Draft.org_id == organization_id, Draft.id == draft_id)
        )
    ).one_or_none()
    if row is None:
        raise DraftRepositoryError("draft_not_found", status=404)
    draft, from_revision = row
    live = await _live_drafts(session, organization_id=organization_id, part_id=draft.part_id)
    latest = await _latest_releases(
        session, organization_id=organization_id, part_ids=[draft.part_id]
    )
    names = await _names(session, {draft.created_by} | _releasers(latest))
    counts = await _file_counts(session, organization_id=organization_id, drafts=[draft])
    sent_back = await _sent_back_asks(
        session, organization_id=organization_id, part_ids=[draft.part_id], draft_ids=[draft.id]
    )
    return _summary(
        draft,
        from_revision,
        live,
        latest.get(draft.part_id),
        names=names,
        file_count=counts.get(draft.id, 0),
        sent_back=sent_back,
    )


def _note_seed(lines: list[str]) -> str:
    """The replace lines as the Note step's first text (R37; the prototype's
    `assembleNote` for the lines typed at a replace)."""

    parts = [_TRAILING_STOPS.sub("", line.strip()) for line in lines if line and line.strip()]
    parts = [part for part in parts if part]
    return ". ".join(parts) + "." if parts else ""


# The slots in the order every file list reads them.
SLOT_ORDER = {"model": 0, "drawing": 1, "related": 2}


async def still_open(
    session: AsyncSession, *, organization_id: UUID, release_node_id: UUID
) -> dict[str, int]:
    """Open issues on a revision (open or in progress, not archived) and
    their open tasks: the "Still open" chips of the draft read and of the
    up-rev read, on the from-revision, whose issues a draft shows (R110; the
    spec's Send and Review steps)."""

    open_threads = select(Thread.id).where(
        Thread.org_id == organization_id,
        Thread.release_node_id == release_node_id,
        Thread.status.in_(_OPEN_THREAD_STATUSES),
        Thread.archived_at.is_(None),
    )
    issues = int(
        (
            await session.execute(select(func.count()).select_from(open_threads.subquery()))
        ).scalar_one()
    )
    tasks = int(
        (
            await session.execute(
                select(func.count(Task.id)).where(
                    Task.org_id == organization_id,
                    Task.thread_id.in_(open_threads),
                    Task.state == "open",
                )
            )
        ).scalar_one()
    )
    return {"issues": issues, "tasks": tasks}


async def draft_files(
    session: AsyncSession, *, organization_id: UUID, draft: Draft
) -> list[dict[str, object]]:
    """The draft's file rows, model, drawing then related. Nothing comes
    from the base for an empty slot (batch 03, 8 Oct), and an old draft's
    carried related rows, which its commit drops, are left out
    (`carried_related_rows`)."""

    files = (
        await session.execute(
            select(DraftFile, FileVersion, ProjectFile)
            .join(
                FileVersion,
                (FileVersion.org_id == DraftFile.org_id)
                & (FileVersion.id == DraftFile.file_version_id),
            )
            .join(
                ProjectFile,
                (ProjectFile.org_id == FileVersion.org_id)
                & (ProjectFile.id == FileVersion.file_id),
            )
            .where(DraftFile.org_id == organization_id, DraftFile.draft_id == draft.id)
            .order_by(DraftFile.added_at, DraftFile.id)
        )
    ).all()
    carried = await carried_related_rows(session, organization_id=organization_id, drafts=[draft])
    files = [
        item
        for item in files
        if not (item[0].slot == "related" and (draft.id, item[0].file_version_id) in carried)
    ]
    ordered = sorted(files, key=lambda row: SLOT_ORDER[row[0].slot])
    names = await _names(session, {row.added_by for row, _version, _file in files})
    return [
        {
            "id": row.id,
            "slot": row.slot,
            "file_id": file.id,
            "file_version_id": version.id,
            "file_name": file.name,
            "file_type": file.file_type,
            "version_number": version.version_number,
            "classification": row.classification,
            "replaced_line": row.replaced_line,
            "added_by": row.added_by,
            "added_by_name": names.get(row.added_by),
            "size_bytes": version.file_size_bytes,
            "added_at": row.added_at,
        }
        for row, version, file in ordered
    ]


async def draft_view(
    session: AsyncSession, *, organization_id: UUID, draft: Draft
) -> dict[str, object]:
    """The draft read: its own files, the note seed, what is still open on
    the from-revision, and whether the line moved (contract section 4.3).
    `inherited_model` and `inherited_drawing` stay on the wire, always null:
    nothing comes from the base (batch 03, 8 Oct)."""

    summary = await draft_summary(session, organization_id=organization_id, draft_id=draft.id)
    files = await draft_files(session, organization_id=organization_id, draft=draft)
    own_model = [row["file_version_id"] for row in files if row["slot"] == "model"]
    pending = (
        await session.execute(
            select(UprevRequest.id).where(
                UprevRequest.org_id == organization_id,
                UprevRequest.draft_id == draft.id,
                UprevRequest.state == "pending",
            )
        )
    ).scalar_one_or_none()
    return {
        **summary,
        "part_id": draft.part_id,
        "project_id": draft.project_id,
        "from_release_node_id": draft.from_release_node_id,
        "note": draft.note,
        "updated_at": draft.updated_at,
        "files": files,
        "inherited_model": None,
        "inherited_drawing": None,
        # The replace lines in the order they were typed.
        "note_seed": _note_seed(
            [
                str(row["replaced_line"])
                for row in sorted(files, key=lambda row: (row["added_at"], str(row["id"])))
                if row["replaced_line"]
            ]
        ),
        "still_open": await still_open(
            session, organization_id=organization_id, release_node_id=draft.from_release_node_id
        ),
        "pending_request_id": pending,
        # Place pin's presence on the draft (R248): its own model is
        # processed (the G3 fix, item 8).
        "model_ready": bool(own_model)
        and own_model[0] in await _ready_models(
            session, organization_id=organization_id, file_version_ids=set(own_model)
        ),
    }


async def revision_records(
    session: AsyncSession, *, organization_id: UUID, part_id: UUID
) -> list[dict[str, object]]:
    """Released revisions newest first, with their record (R82, R144, R239).

    Read from the node's release rows. A release made by an up-rev
    carries the ask's note, its approvers, and `from_revision`, the revision
    its draft came from; withdrawn and sent-back asks are never read here
    (R158). `no_approval` marks a release that carried no approver: no
    ask (the first revision, a release from before the rebuild) or an ask with
    nobody asked (R45). The node's first revision alone can be
    `files_editable`: while no draft exists from it and the node has not moved
    on (R196, R223, R239). That first revision is the release with no parent,
    which is Rev 1 unless the node was born at another number (R334).
    """
    releases = list(
        (
            await session.execute(
                select(Node)
                .where(
                    Node.org_id == organization_id,
                    Node.part_id == part_id,
                    Node.kind == "release",
                    # The database refuses a release row with no number; a
                    # legacy one would be skipped rather than break the read.
                    Node.revision_number.is_not(None),
                )
                .order_by(Node.revision_number.desc(), Node.id)
            )
        ).scalars()
    )
    if not releases:
        return []
    release_ids = [release.id for release in releases]
    requests = {
        request.released_node_id: request
        for request in (
            await session.execute(
                select(UprevRequest).where(
                    UprevRequest.org_id == organization_id,
                    UprevRequest.part_id == part_id,
                    UprevRequest.state == "approved",
                    UprevRequest.released_node_id.in_(release_ids),
                )
            )
        ).scalars()
    }
    approvals: dict[UUID, list[UprevApprover]] = {}
    askers: dict[UUID, int] = {}
    if requests:
        for approver in (
            await session.execute(
                select(UprevApprover)
                .where(
                    UprevApprover.org_id == organization_id,
                    UprevApprover.request_id.in_([request.id for request in requests.values()]),
                )
                .order_by(UprevApprover.answered_at, UprevApprover.user_id)
            )
        ).scalars():
            askers[approver.request_id] = askers.get(approver.request_id, 0) + 1
            if approver.answer == "approved":
                approvals.setdefault(approver.request_id, []).append(approver)
    from_numbers = {
        draft_id: number
        for draft_id, number in (
            await session.execute(
                select(Draft.id, Node.revision_number)
                .join(
                    Node,
                    (Node.org_id == Draft.org_id) & (Node.id == Draft.from_release_node_id),
                )
                .where(
                    Draft.org_id == organization_id,
                    Draft.id.in_([request.draft_id for request in requests.values()]),
                )
            )
        ).all()
    } if requests else {}
    checkin_notes = {
        checkin_id: note
        for checkin_id, note in (
            await session.execute(
                select(Checkin.id, Checkin.note).where(
                    Checkin.org_id == organization_id,
                    Checkin.id.in_(
                        [
                            release.promoted_checkin_id
                            for release in releases
                            if release.promoted_checkin_id is not None
                            and release.release_reason == "checkin"
                        ]
                    ),
                )
            )
        ).all()
    }
    models = {
        checkin_id: file_version_id
        for checkin_id, file_version_id in (
            await session.execute(
                select(CheckinFile.checkin_id, CheckinFile.file_version_id).where(
                    CheckinFile.org_id == organization_id,
                    CheckinFile.checkin_id.in_(
                        [
                            release.promoted_checkin_id
                            for release in releases
                            if release.promoted_checkin_id is not None
                        ]
                    ),
                    CheckinFile.role == "model",
                )
            )
        ).all()
    }
    ready_models = await _ready_models(
        session, organization_id=organization_id, file_version_ids=set(models.values())
    )
    # The node's first revision is the release with no parent, whatever its
    # number: a node born at Rev 7 has no Rev 1 (R334). The node has moved on
    # once any release chains from another.
    moved_on = any(release.parent_id is not None for release in releases)
    drafts_from_first = False
    if not moved_on:
        # Every release row here is the first revision; a draft from any of
        # them freezes it.
        drafts_from_first = (
            await session.execute(
                select(Draft.id)
                .where(
                    Draft.org_id == organization_id,
                    Draft.part_id == part_id,
                    Draft.deleted_at.is_(None),
                    Draft.from_release_node_id.in_(release_ids),
                )
                .limit(1)
            )
        ).scalar_one_or_none() is not None
    names = await _names(
        session,
        {release.released_by for release in releases if release.released_by}
        | {approver.user_id for rows in approvals.values() for approver in rows},
    )
    from app.repositories.structure_captures import snapshot_states
    structure_states = await snapshot_states(session, organization_id=organization_id, release_ids=release_ids)
    records: list[dict[str, object]] = []
    for release in releases:
        request = requests.get(release.id)
        number = release.revision_number or 0
        from_revision = from_numbers.get(request.draft_id) if request is not None else None
        records.append(
            {
                "release_node_id": release.id,
                "revision_number": number,
                "note": (
                    request.note
                    if request is not None
                    else checkin_notes.get(release.promoted_checkin_id)
                    if release.promoted_checkin_id is not None
                    else None
                ),
                "released_at": release.released_at,
                "structure_snapshot_state": structure_states[release.id],
                "released_by": release.released_by,
                "released_by_name": names.get(release.released_by) if release.released_by else None,
                "approved_by": [
                    {
                        "user_id": approver.user_id,
                        "name": names.get(approver.user_id),
                        "approved_at": approver.answered_at,
                    }
                    for approver in (approvals.get(request.id, []) if request is not None else [])
                ],
                "no_approval": request is None or askers.get(request.id, 0) == 0,
                # Whenever an up-rev made it; the front end words it only when
                # it is older than the previous revision (R144).
                "from_revision": from_revision,
                "files_editable": (
                    release.parent_id is None and not moved_on and not drafts_from_first
                ),
                # Place pin's presence (R248): the revision's model is processed.
                "model_ready": models.get(release.promoted_checkin_id) in ready_models,
            }
        )
    return records


_READY_MODELS = text(
    """
    select version.id
    from unnest(cast(:file_version_ids as uuid[])) as requested(id)
    join public.file_versions as version
      on version.org_id = cast(:organization_id as uuid) and version.id = requested.id
    left join lateral (
      select job.status::text as status
      from public.processing_jobs as job
      where job.org_id = version.org_id and job.file_version_id = version.id
      order by job.created_at desc, job.id desc
      limit 1
    ) as latest on true
    where coalesce(latest.status, '') not in ('queued', 'processing')
      and (
        latest.status = 'ready'
        or exists (
          select 1
          from public.processing_artifacts as artifact
          where artifact.org_id = version.org_id and artifact.file_version_id = version.id
        )
      )
    """
)


async def _ready_models(
    session: AsyncSession, *, organization_id: UUID, file_version_ids: set[UUID]
) -> set[UUID]:
    """The versions whose newest processing job is ready, as the processing
    status read words it (`processing_runtime._READ_FILE_VERSION_STATUSES`):
    a queued or running job is not, artifacts already made are."""

    if not file_version_ids:
        return set()
    return set(
        (
            await session.execute(
                _READY_MODELS,
                {
                    "organization_id": str(organization_id),
                    "file_version_ids": [str(value) for value in sorted(file_version_ids, key=str)],
                },
            )
        ).scalars()
    )
