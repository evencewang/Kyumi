"""Up-rev asks: the rows behind send, approve, send back, the release and
the request read (20-uprev; contract section 4.4).

A draft is sent with a note and the people picked, frozen at send (R26, R42).
All must approve; the last answer releases in the same transaction (R24, R43).
Every command takes the node's `parts` row `for update` first, as every draft
write does, then the ask's or the draft's row, and reads the state again under
the locks, so lock order decides a race (R181, R266). Withdrawing is the
drafts repository's `withdraw_request`, shared with deleting a draft and
removing a node; a send back and a person's removal end an ask through one
path, which raises the same Blocker (R238).
"""

from __future__ import annotations

from collections.abc import Collection
from datetime import datetime
from typing import Literal
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5

from pydantic_core import to_jsonable_python
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.product_analytics import (
    IssueRaised,
    RevisionApproved,
    RevisionReleased,
    RevisionSentBack,
    RevisionSentForApproval,
    defer_product_event,
    severity_label,
    whole_seconds,
)
from app.models.collaboration import Thread, ThreadRead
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
from app.repositories.drafts import (
    _OPEN_THREAD_STATUSES,
    SLOT_ORDER,
    DraftRepositoryError,
    _latest_releases,
    _line_moved,
    _names,
    ask_ended,
    carried_related_rows,
    draft_aim,
    draft_files,
    draft_summary,
    effective_target,
    lock_draft_for_write,
    lock_request,
    sent_back_ask,
    share_memberships,
    still_open,
)
from app.repositories.part_membership import (
    PartMembershipRepositoryError,
    ReleasedRelatedFile,
    RevisionOneFile,
    check_release,
    release_revision,
)
from app.services.draft_events import (
    append_draft_changed,
    append_queue_changed,
    append_uprev_changed,
)
from app.services.issue_events import append_issue_changed


# A thread's title holds 200 characters (`threads_title_bounded`).
_TITLE_LENGTH = 200


def blocker_thread_id(request_id: UUID) -> UUID:
    """The Blocker a send back raises, found again from its ask: the Sent back
    window opens it, and a person's removal raises it the same way (B6)."""

    return uuid5(NAMESPACE_URL, f"kyumi:uprev-blocker:{request_id}")


async def _revision_number(
    session: AsyncSession, *, organization_id: UUID, release_node_id: UUID
) -> int:
    return int(
        (
            await session.execute(
                select(Node.revision_number).where(
                    Node.org_id == organization_id, Node.id == release_node_id
                )
            )
        ).scalar_one()
    )


def _require_approvers(
    *, approver_ids: Collection[UUID], sender: UUID, members: Collection[UUID]
) -> None:
    """Everyone asked is in the org, and nobody approves their own send (R7,
    R42). `members` are the rows the send holds `for share`."""

    if sender in approver_ids:
        raise DraftRepositoryError("approver_is_sender", status=422)
    unknown = sorted((user_id for user_id in approver_ids if user_id not in members), key=str)
    if unknown:
        raise DraftRepositoryError(
            "approver_not_member",
            status=422,
            details={"approver_ids": [str(user_id) for user_id in unknown]},
        )


async def _pending_ask(
    session: AsyncSession, *, organization_id: UUID, draft_id: UUID
) -> UprevRequest | None:
    return (
        await session.execute(
            select(UprevRequest).where(
                UprevRequest.org_id == organization_id,
                UprevRequest.draft_id == draft_id,
                UprevRequest.state == "pending",
            )
        )
    ).scalar_one_or_none()


# The release's refusals, in the drafts module's words.
_RELEASE_REFUSALS = {
    "command_invalid": 422,
    "file_grouped": 409,
    "file_not_found": 404,
    "fileset_incomplete": 409,
    "related_files_remain": 409,
}


def _release_refusal(error: PartMembershipRepositoryError) -> DraftRepositoryError:
    return DraftRepositoryError(
        error.code, status=_RELEASE_REFUSALS.get(error.code, 409), details=error.details or None
    )


async def _release_files(
    session: AsyncSession, *, organization_id: UUID, draft: Draft
) -> tuple[list[RevisionOneFile], list[ReleasedRelatedFile]]:
    """What the release holds: exactly the files uploaded in the draft, its
    model, its drawing and its related rows, once each, each related row with
    the kind its own row carries (R336), else "others". Nothing comes from the
    base: a slot left empty stays empty in the new revision (batch 03, Jimmy 8
    Oct ruling 1).

    On a draft opened before batch 03 (no number of its own), a related row
    whose file version is already a live related row of the draft's base is
    one "Bring files from Rev n" carried (the test that start used): it is
    dropped here, so only files uploaded in the draft are released (Jimmy 8
    Oct, 3B). A draft started since carries nothing, so a row on it is one
    added on the draft, whatever it holds."""

    rows = (
        await session.execute(
            select(DraftFile, FileVersion.file_id)
            .join(
                FileVersion,
                (FileVersion.org_id == DraftFile.org_id)
                & (FileVersion.id == DraftFile.file_version_id),
            )
            .where(DraftFile.org_id == organization_id, DraftFile.draft_id == draft.id)
            .order_by(DraftFile.added_at, DraftFile.id)
        )
    ).all()
    own = {
        row.slot: RevisionOneFile(file_id=file_id, file_version_id=row.file_version_id, role=row.slot)
        for row, file_id in rows
        if row.slot != "related"
    }
    files = [own[slot] for slot in ("model", "drawing") if slot in own]
    carried = await carried_related_rows(session, organization_id=organization_id, drafts=[draft])
    seen = {item.file_version_id for item in files}
    related: list[ReleasedRelatedFile] = []
    for row, _file_id in rows:
        if (
            row.slot != "related"
            or row.file_version_id in seen
            or (draft.id, row.file_version_id) in carried
        ):
            continue
        seen.add(row.file_version_id)
        related.append(
            ReleasedRelatedFile(
                file_version_id=row.file_version_id,
                classification=row.classification or "others",
                associated_by=row.added_by,
                associated_at=row.added_at,
            )
        )
    return files, related


async def _carry_issues(
    session: AsyncSession, *, organization_id: UUID, part_id: UUID, release_id: UUID
) -> list[UUID]:
    """Every open issue marked Carry forward on any released revision of the
    node moves to the new one: its tasks, comments and pin come with it, it
    remembers the revision it left, and the mark clears (R38, R189); the
    first release takes them all."""

    return list(
        (
            await session.execute(
                update(Thread)
                .where(
                    Thread.org_id == organization_id,
                    Thread.part_id == part_id,
                    Thread.carry.is_(True),
                    Thread.release_node_id.is_not(None),
                    Thread.release_node_id != release_id,
                    Thread.archived_at.is_(None),
                    Thread.status.in_(_OPEN_THREAD_STATUSES),
                )
                .values(
                    from_release_node_id=Thread.release_node_id,
                    release_node_id=release_id,
                    carry=False,
                )
                .returning(Thread.id)
                .execution_options(synchronize_session=False)
            )
        ).scalars()
    )


async def release_request(
    session: AsyncSession,
    *,
    organization_id: UUID,
    part: Part,
    request: UprevRequest,
    draft: Draft,
    released_by: UUID,
    now: datetime,
    operation_id: UUID,
    approver_count: int,
    held: tuple[list[RevisionOneFile], list[ReleasedRelatedFile]] | None = None,
) -> Node:
    """The release transaction (tasks.md B2; contract section 4.4), under the
    locks its caller holds: the node's next revision from the draft's files
    (`release_revision`), numbered as the ask stored, or the latest plus one
    when that number was taken meanwhile, the carried issues re-keyed to it, the draft gone
    (its file rows with it, every file version kept), and the ask approved,
    naming the release and the number it took. Reported as released on the
    ask and the draft. `held` is the draft's files when the caller has just
    read them under the same locks (a send with nobody picked). `approver_count`
    is how many were asked, 0 for a send with nobody picked
    (refine-product-analytics D7)."""

    files, related = held or await _release_files(
        session, organization_id=organization_id, draft=draft
    )
    try:
        release = await release_revision(
            session,
            organization_id=organization_id,
            part=part,
            files=files,
            related=related,
            # The number the ask stored; the next free one if someone took it
            # meanwhile, recomputed under the node's row (batch 03).
            revision_number=request.target_revision_number,
            note=request.note,
            released_by=released_by,
            operation_id=operation_id,
            now=now,
        )
    except PartMembershipRepositoryError as error:
        raise _release_refusal(error) from error
    await _carry_issues(
        session, organization_id=organization_id, part_id=part.id, release_id=release.id
    )
    await _queue_line_moved(
        session,
        organization_id=organization_id,
        part_id=part.id,
        released=request.id,
        released_number=int(release.revision_number or 0),
        by=released_by,
        operation_id=operation_id,
    )
    await session.execute(
        delete(DraftFile).where(DraftFile.org_id == organization_id, DraftFile.draft_id == draft.id)
    )
    draft.state = "open"
    draft.deleted_at = now
    draft.deleted_by = released_by
    draft.updated_at = now
    request.state = "approved"
    request.closed_at = now
    request.closed_by = released_by
    request.released_node_id = release.id
    request.target_revision_number = int(release.revision_number or 0)
    await session.flush()
    defer_product_event(
        session,
        RevisionReleased(
            org_id=organization_id,
            actor_user_id=released_by,
            project_id=request.project_id,
            request_id=request.id,
            revision_number=request.target_revision_number,
            approver_count=approver_count,
            seconds_since_sent=whole_seconds(request.sent_at, now),
        ),
    )
    await append_uprev_changed(
        session,
        org_id=organization_id,
        project_id=request.project_id,
        part_id=request.part_id,
        request_id=request.id,
        kind="released",
        actor_user_id=released_by,
        operation_id=operation_id,
    )
    await append_draft_changed(
        session,
        org_id=organization_id,
        project_id=draft.project_id,
        part_id=draft.part_id,
        draft_id=draft.id,
        kind="released",
        actor_user_id=released_by,
        operation_id=operation_id,
    )
    return release


async def send_draft(
    session: AsyncSession,
    *,
    organization_id: UUID,
    draft_id: UUID,
    note: str,
    approver_ids: list[UUID],
    to_revision: int,
    sender: UUID,
    now: datetime,
    operation_id: UUID,
) -> UprevRequest:
    """Send an open draft for approval by anyone in the org (R42, R52).

    Takes the node's row, then the draft's, `for update`, and reads the state
    under them (reviews/spec-verify-risk.md finding 27). A draft already in
    review answers `already_pending`, naming who sent it. The ask targets the
    draft's effective number (the one it aims at, else the revision after the
    node's latest; batch 03); a window that showed another number is refused
    once with `stale_target` and the corrected pair (R151). What the
    release would refuse is refused now, so no ask waits that could never
    release. The people picked are frozen on the ask, one answer each (R26,
    R43), and the draft locks (R29); with nobody picked it releases at once
    (R45). The Queue rows are derived by the Queue read (30-queue).

    The memberships of the sender and of everyone picked are read `for
    share` before the node's row, so a removal of one of them either waits
    for this send, and then sends its ask back, or runs first, and then the
    send is refused (the 20-uprev G2 review).
    """
    members = await share_memberships(
        session, organization_id=organization_id, user_ids=[*approver_ids, sender]
    )
    if sender not in members:
        raise DraftRepositoryError("not_a_member", status=403)
    part, draft = await lock_draft_for_write(
        session, organization_id=organization_id, draft_id=draft_id
    )
    if draft.state == "in_review":
        # The four keys always, null when the waiting ask cannot be read.
        pending = await _pending_ask(session, organization_id=organization_id, draft_id=draft.id)
        names = await _names(session, {pending.sent_by}) if pending is not None else {}
        raise DraftRepositoryError(
            "already_pending",
            details={
                "request_id": str(pending.id) if pending is not None else None,
                "sent_by": str(pending.sent_by) if pending is not None else None,
                "sent_by_name": names.get(pending.sent_by) if pending is not None else None,
                "sent_at": pending.sent_at.isoformat() if pending is not None else None,
            },
        )
    _require_approvers(approver_ids=approver_ids, sender=sender, members=members)
    from_revision = await _revision_number(
        session, organization_id=organization_id, release_node_id=draft.from_release_node_id
    )
    latest = (
        await _latest_releases(session, organization_id=organization_id, part_ids=[part.id])
    ).get(part.id)
    # The draft's effective number (batch 03): the one it aims at, else the
    # next free one; a draft opened before batch 03 aims at the latest plus one.
    latest_number = (latest.revision_number or 0) if latest is not None else 1
    target = effective_target(draft.target_revision_number, latest_number)
    if to_revision != target:
        releaser = {latest.released_by} if latest is not None and latest.released_by else set()
        moved = _line_moved(
            draft_aim(draft, from_revision), latest, await _names(session, releaser)
        )
        raise DraftRepositoryError(
            "stale_target",
            details=to_jsonable_python(
                {"from_revision": from_revision, "to_revision": target, "line_moved": moved}
            ),
        )
    files, related = await _release_files(session, organization_id=organization_id, draft=draft)
    if not files and (related or part.kind == "part"):
        # A revision holds what was uploaded in its draft and nothing else
        # (batch 03, Jimmy 8 Oct ruling 1), so one with no model and no
        # drawing is refused here, before any ask is stored: related files
        # alone have no Check-in to stand on, and a part's empty draft has
        # nothing to commit (the commit window keeps Files' Next off until a
        # file is added; a part needs its model, as `rev1_empty`). An
        # assembly's empty draft still releases its structure alone (R48,
        # the structure capture), as the start lets it begin with no model.
        # Both refusals name the number the window shows.
        raise DraftRepositoryError(
            "related_files_remain" if related else "release_files_empty",
            details={"to_revision": target},
        )
    if approver_ids:
        # Someone waits: refuse now what the release would refuse. With
        # nobody picked the release below checks under its own locks.
        try:
            await check_release(
                session, organization_id=organization_id, part=part, files=files, related=related
            )
        except PartMembershipRepositoryError as error:
            raise _release_refusal(error) from error
    earlier = await sent_back_ask(
        session, organization_id=organization_id, part_id=part.id, draft_id=draft.id
    )
    request = UprevRequest(
        id=uuid4(),
        org_id=organization_id,
        project_id=draft.project_id,
        part_id=draft.part_id,
        draft_id=draft.id,
        sent_by=sender,
        sent_at=now,
        note=note,
        state="pending",
        target_revision_number=target,
    )
    session.add(request)
    await session.flush()
    session.add_all(
        [
            UprevApprover(
                org_id=organization_id, request_id=request.id, user_id=user_id, added_at=now
            )
            for user_id in approver_ids
        ]
    )
    # The draft keeps the note last sent, for the next send after a send back.
    draft.state = "in_review"
    draft.note = note
    draft.updated_at = now
    await session.flush()
    if not approver_ids:
        # Nobody picked: it releases at once, the sender releasing (R45).
        await release_request(
            session,
            organization_id=organization_id,
            part=part,
            request=request,
            draft=draft,
            released_by=sender,
            now=now,
            operation_id=operation_id,
            approver_count=0,
            held=(files, related),
        )
        # Nobody was asked, so no Queue held a row for it (30-queue B4).
        await _queue_sent_again(
            session,
            organization_id=organization_id,
            earlier=earlier,
            sender=sender,
            operation_id=operation_id,
        )
        return request
    # Sent for approval only when someone was asked; `resend` when the draft's
    # last ask was sent back (refine-product-analytics D7).
    defer_product_event(
        session,
        RevisionSentForApproval(
            org_id=organization_id,
            actor_user_id=sender,
            project_id=request.project_id,
            request_id=request.id,
            approver_count=len(approver_ids),
            resend=earlier is not None,
        ),
    )
    await append_uprev_changed(
        session,
        org_id=organization_id,
        project_id=request.project_id,
        part_id=request.part_id,
        request_id=request.id,
        kind="sent",
        actor_user_id=sender,
        operation_id=operation_id,
    )
    await append_draft_changed(
        session,
        org_id=organization_id,
        project_id=draft.project_id,
        part_id=draft.part_id,
        draft_id=draft.id,
        kind="sent",
        actor_user_id=sender,
        operation_id=operation_id,
    )
    await append_queue_changed(
        session,
        org_id=organization_id,
        user_ids=[*approver_ids, sender],
        request_id=request.id,
        kind="sent",
        actor_user_id=sender,
        operation_id=operation_id,
    )
    await _queue_sent_again(
        session,
        organization_id=organization_id,
        earlier=earlier,
        sender=sender,
        operation_id=operation_id,
    )
    return request


async def _queue_line_moved(
    session: AsyncSession,
    *,
    organization_id: UUID,
    part_id: UUID,
    released: UUID,
    released_number: int,
    by: UUID,
    operation_id: UUID,
) -> None:
    """A release moves the number of every other ask row of the node that
    aimed at it or below (R151; batch 03): each such pending ask's sender and
    unanswered approvers, and the sender of each live draft's Sent back row
    whose draft aimed at it or below, or aims at nothing (opened before batch
    03; the fix card, item 5), hear of it on their Queue (30-queue B4), under
    the node's row the release holds, which every ask path takes first. An ask
    or a draft aiming above the number released keeps its number and hears
    nothing."""

    others = list(
        (
            await session.execute(
                select(UprevRequest)
                .where(
                    UprevRequest.org_id == organization_id,
                    UprevRequest.part_id == part_id,
                    UprevRequest.state == "pending",
                    UprevRequest.id != released,
                    UprevRequest.target_revision_number <= released_number,
                )
                .order_by(UprevRequest.id)
            )
        ).scalars()
    )
    for other in others:
        waiting = (
            await session.execute(
                select(UprevApprover.user_id).where(
                    UprevApprover.org_id == organization_id,
                    UprevApprover.request_id == other.id,
                    UprevApprover.answer.is_(None),
                )
            )
        ).scalars()
        await append_queue_changed(
            session,
            org_id=organization_id,
            user_ids=[*waiting, other.sent_by],
            request_id=other.id,
            kind="line_moved",
            actor_user_id=by,
            operation_id=operation_id,
        )
    for draft_id in (
        await session.execute(
            select(Draft.id)
            .where(
                Draft.org_id == organization_id,
                Draft.part_id == part_id,
                Draft.deleted_at.is_(None),
                Draft.target_revision_number.is_(None)
                | (Draft.target_revision_number <= released_number),
            )
            .order_by(Draft.id)
        )
    ).scalars():
        earlier = await sent_back_ask(
            session, organization_id=organization_id, part_id=part_id, draft_id=draft_id
        )
        if earlier is not None:
            await append_queue_changed(
                session,
                org_id=organization_id,
                user_ids=[earlier.sent_by],
                request_id=earlier.id,
                kind="line_moved",
                actor_user_id=by,
                operation_id=operation_id,
            )


async def _queue_sent_again(
    session: AsyncSession,
    *,
    organization_id: UUID,
    earlier: UprevRequest | None,
    sender: UUID,
    operation_id: UUID,
) -> None:
    """Sent again: the earlier ask's "Sent back" row leaves its sender's Queue
    (R241)."""

    if earlier is None:
        return
    await append_queue_changed(
        session,
        org_id=organization_id,
        user_ids=[earlier.sent_by],
        request_id=earlier.id,
        kind="sent_again",
        actor_user_id=sender,
        operation_id=operation_id,
    )


async def approve_request(
    session: AsyncSession,
    *,
    organization_id: UUID,
    request_id: UUID,
    approver: UUID,
    now: datetime,
    operation_id: UUID,
) -> UprevRequest:
    """An approval by a person asked who has not answered (R43).

    Locks the node's row, then the ask's, and only then reads the answers
    (reviews/spec-verify-risk.md finding 25), so two last approvals give one
    release (R181). An ask no longer pending answers `ask_ended` with how it
    ended; an answer is never changed (prototype R43). When every person
    asked has approved, the same transaction releases (R24).
    """
    part, request = await lock_request(
        session, organization_id=organization_id, request_id=request_id
    )
    if request.state != "pending":
        raise await ask_ended(session, request)
    answers, mine = await _answers(
        session, organization_id=organization_id, request=request, user_id=approver
    )
    draft = await _locked_draft(session, organization_id=organization_id, draft_id=request.draft_id)
    mine.answer = "approved"
    mine.answered_at = now
    await session.flush()
    await append_uprev_changed(
        session,
        org_id=organization_id,
        project_id=request.project_id,
        part_id=request.part_id,
        request_id=request.id,
        kind="answered",
        actor_user_id=approver,
        operation_id=operation_id,
    )
    released = all(row.answer == "approved" for row in answers)
    # This approver's answer, before the release it may trigger
    # (refine-product-analytics D7).
    defer_product_event(
        session,
        RevisionApproved(
            org_id=organization_id,
            actor_user_id=approver,
            project_id=request.project_id,
            request_id=request.id,
            final=released,
            seconds_since_sent=whole_seconds(request.sent_at, now),
        ),
    )
    if released:
        await release_request(
            session,
            organization_id=organization_id,
            part=part,
            request=request,
            draft=draft,
            released_by=approver,
            now=now,
            operation_id=operation_id,
            approver_count=len(answers),
        )
    # The answerer's row leaves, and the sender's row waiting on them; no
    # other Queue changes (30-queue B4).
    await append_queue_changed(
        session,
        org_id=organization_id,
        user_ids=[approver, request.sent_by],
        request_id=request.id,
        kind="released" if released else "answered",
        actor_user_id=approver,
        operation_id=operation_id,
    )
    return request


async def _answers(
    session: AsyncSession, *, organization_id: UUID, request: UprevRequest, user_id: UUID
) -> tuple[list[UprevApprover], UprevApprover]:
    """Every answer slot of a pending ask, and the caller's: only the people
    asked answer, and each once (R43)."""

    answers = list(
        (
            await session.execute(
                select(UprevApprover).where(
                    UprevApprover.org_id == organization_id,
                    UprevApprover.request_id == request.id,
                )
            )
        ).scalars()
    )
    mine = next((row for row in answers if row.user_id == user_id), None)
    if mine is None:
        raise DraftRepositoryError("answer_forbidden", status=403)
    if mine.answer is not None:
        raise DraftRepositoryError("already_answered", details={"answer": mine.answer})
    return answers, mine


async def _locked_draft(session: AsyncSession, *, organization_id: UUID, draft_id: UUID) -> Draft:
    return (
        await session.execute(
            select(Draft)
            .where(Draft.org_id == organization_id, Draft.id == draft_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one()


async def send_back_request(
    session: AsyncSession,
    *,
    organization_id: UUID,
    request_id: UUID,
    by: UUID,
    note: str,
    severity: str,
    now: datetime,
    operation_id: UUID,
) -> UprevRequest:
    """A send back by a person asked who has not answered (R36, R47).

    The same lock order as approve before the answers are read, so lock order
    decides a race: a send back that lands first ends the ask even after
    earlier approvals, and one that lands after the release answers
    `already_released` (R181, R266). The first send back ends the ask for
    everyone and opens the draft again; the note becomes a Blocker on the
    from-revision (`_end_with_send_back`). The sender's Queue gains its "Sent
    back" row (R241).
    """
    _part, request = await lock_request(
        session, organization_id=organization_id, request_id=request_id
    )
    if request.state != "pending":
        raise await ask_ended(
            session,
            request,
            "already_released" if request.state == "approved" else "ask_ended",
        )
    answers, mine = await _answers(
        session, organization_id=organization_id, request=request, user_id=by
    )
    draft = await _locked_draft(session, organization_id=organization_id, draft_id=request.draft_id)
    await _end_with_send_back(
        session,
        organization_id=organization_id,
        request=request,
        draft=draft,
        answers=answers,
        answer=mine,
        note=note,
        answer_note=note,
        severity=severity,
        closed_by=by,
        author=by,
        now=now,
        operation_id=operation_id,
        cause="approver",
    )
    return request


def short_name(name: str | None) -> str:
    """A person as the app's tiles name them: "Dana Kim" reads "Dana K", one
    word stays whole, and a person with no name reads "Someone"."""

    parts = (name or "").split()
    if not parts:
        return "Someone"
    if len(parts) == 1:
        return parts[0]
    return f"{parts[0]} {parts[-1][0].upper()}"


async def send_back_for_removal(
    session: AsyncSession,
    *,
    organization_id: UUID,
    request_id: UUID,
    removed: UUID,
    removed_name: str | None,
    by: UUID,
    now: datetime,
    operation_id: UUID,
) -> bool:
    """A person removed from the org while an ask waits on their answer sends
    it back (R160, R238; ruled at the swap): their answer row reads sent back,
    now, with the Blocker's title; the ask is ended by the owner who removed
    them; the Blocker is Kyumi's, "Dana K was removed from the org while this
    up-rev waited", raised as a send back's is. Nobody tells the removed
    person's Queue. An ask they already approved stays as it is, their answer
    standing and the others still answering; so does an ask that ended.
    Answers whether it sent the ask back.
    """
    _part, request = await lock_request(
        session, organization_id=organization_id, request_id=request_id
    )
    if request.state != "pending":
        return False
    answers = list(
        (
            await session.execute(
                select(UprevApprover).where(
                    UprevApprover.org_id == organization_id,
                    UprevApprover.request_id == request.id,
                )
            )
        ).scalars()
    )
    theirs = next((row for row in answers if row.user_id == removed), None)
    if theirs is None or theirs.answer is not None:
        return False
    draft = await _locked_draft(session, organization_id=organization_id, draft_id=request.draft_id)
    note = f"{short_name(removed_name)} was removed from the org while this up-rev waited"
    await _end_with_send_back(
        session,
        organization_id=organization_id,
        request=request,
        draft=draft,
        answers=answers,
        answer=theirs,
        note=note,
        answer_note=_blocker_title(note),
        severity="maj",
        closed_by=by,
        author=None,
        now=now,
        operation_id=operation_id,
        cause="member_removed",
        quiet=(removed,),
    )
    return True


def _blocker_title(note: str) -> str:
    """A thread's title holds 200 characters; a longer note is cut there."""

    return note if len(note) <= _TITLE_LENGTH else note[: _TITLE_LENGTH - 1].rstrip() + "…"


async def _end_with_send_back(
    session: AsyncSession,
    *,
    organization_id: UUID,
    request: UprevRequest,
    draft: Draft,
    answers: list[UprevApprover],
    answer: UprevApprover,
    note: str,
    severity: str,
    answer_note: str,
    closed_by: UUID,
    author: UUID | None,
    now: datetime,
    operation_id: UUID,
    cause: Literal["approver", "member_removed"],
    quiet: Collection[UUID] = (),
) -> Thread:
    """What a send back writes, from an approver's answer or a person's
    removal, under the node's and the ask's locks: the answer, the ask ended
    for everyone, the draft open again, and one Blocker on the from-revision
    titled with the note (the whole note in the body when the title had to cut
    it), tagged with the draft's name, else its pair as every surface reads it
    ("next" with more than one live draft, R40), marked Carry forward and
    opening on its Tasks (R36, R240; prototype `commitDecision`). Its id is
    the ask's (`blocker_thread_id`); with no `author` it is Kyumi's (R238).
    Reported as sent back on the ask, raised on the Issue, and on the Queue
    of each person on the ask but those in `quiet`. `cause` says whether an
    approver or a person's removal sent it back (refine-product-analytics D7).
    """
    answer.answer = "sent_back"
    answer.answered_at = now
    answer.answer_note = answer_note
    request.state = "sent_back"
    request.closed_at = now
    request.closed_by = closed_by
    draft.state = "open"
    draft.updated_at = now
    pair = await draft_summary(session, organization_id=organization_id, draft_id=draft.id)
    title = _blocker_title(note)
    blocker = Thread(
        id=blocker_thread_id(request.id),
        org_id=organization_id,
        project_id=draft.project_id,
        part_id=draft.part_id,
        release_node_id=draft.from_release_node_id,
        created_by=author,
        author_display_name=None if author is not None else "Kyumi",
        thread_type="blocker",
        severity=severity,
        title=title,
        body=note if title != note else "",
        status="open",
        carry=True,
        born_as_task=True,
        draft_label=draft.name
        or f"Draft {pair['from_revision']} › {pair['to_revision'] or 'next'}",
        created_at=now,
        updated_at=now,
    )
    session.add(blocker)
    if author is not None:
        # Its author has read it; everyone else reads it unread (R123).
        session.add(ThreadRead(org_id=organization_id, user_id=author, thread_id=blocker.id))
    await session.flush()
    await append_uprev_changed(
        session,
        org_id=organization_id,
        project_id=request.project_id,
        part_id=request.part_id,
        request_id=request.id,
        kind="sent_back",
        actor_user_id=closed_by,
        operation_id=operation_id,
    )
    defer_product_event(
        session,
        RevisionSentBack(
            org_id=organization_id,
            actor_user_id=closed_by,
            project_id=request.project_id,
            request_id=request.id,
            cause=cause,
            seconds_since_sent=whole_seconds(request.sent_at, now),
        ),
    )
    await append_issue_changed(
        session,
        org_id=organization_id,
        project_id=draft.project_id,
        part_id=draft.part_id,
        release_node_id=draft.from_release_node_id,
        thread_id=blocker.id,
        kind="raised",
        actor_user_id=closed_by,
        operation_id=operation_id,
    )
    # The send-back Blocker is raised here, not through the collaboration catalog's `_report`
    # (add-product-analytics D3).
    defer_product_event(
        session,
        IssueRaised(
            org_id=organization_id,
            actor_user_id=closed_by,
            project_id=draft.project_id,
            issue_id=blocker.id,
            issue_type="blocker",
            severity=severity_label(severity),
        ),
    )
    # The rows of everyone who had not approved leave, the answerer's with
    # them, and the sender's turn into one Sent back row (30-queue B4).
    await append_queue_changed(
        session,
        org_id=organization_id,
        user_ids=[
            user_id
            for user_id in [
                *(row.user_id for row in answers if row.answer != "approved"),
                request.sent_by,
            ]
            if user_id not in quiet
        ],
        request_id=request.id,
        kind="sent_back",
        actor_user_id=closed_by,
        operation_id=operation_id,
    )
    return blocker


async def request_view(
    session: AsyncSession, *, organization_id: UUID, request: UprevRequest
) -> dict[str, object]:
    """One ask as its commands answer it: the note, who sent it and when,
    each person asked with their answer, and how it ended (R80, R148)."""

    approvers = list(
        (
            await session.execute(
                select(UprevApprover).where(
                    UprevApprover.org_id == organization_id,
                    UprevApprover.request_id == request.id,
                )
            )
        ).scalars()
    )
    from_revision = (
        await session.execute(
            select(Node.revision_number)
            .join(Draft, (Draft.org_id == Node.org_id) & (Draft.from_release_node_id == Node.id))
            .where(Draft.org_id == organization_id, Draft.id == request.draft_id)
        )
    ).scalar_one()
    names = await _names(
        session,
        {request.sent_by, *([request.closed_by] if request.closed_by else [])}
        | {approver.user_id for approver in approvers},
    )
    approvers.sort(
        key=lambda approver: ((names.get(approver.user_id) or "").casefold(), str(approver.user_id))
    )
    blocker = None
    if request.state == "sent_back":
        blocker = (
            await session.execute(
                select(Thread.id).where(
                    Thread.org_id == organization_id, Thread.id == blocker_thread_id(request.id)
                )
            )
        ).scalar_one_or_none()
    return {
        "id": request.id,
        "part_id": request.part_id,
        "project_id": request.project_id,
        "draft_id": request.draft_id,
        "state": request.state,
        "note": request.note,
        "sent_by": request.sent_by,
        "sent_by_name": names.get(request.sent_by),
        "sent_at": request.sent_at,
        "closed_by": request.closed_by,
        "closed_by_name": names.get(request.closed_by) if request.closed_by else None,
        "closed_at": request.closed_at,
        "from_revision": from_revision,
        "target_revision_number": request.target_revision_number,
        "released_node_id": request.released_node_id,
        "blocker_thread_id": blocker,
        "approvers": [
            {
                "user_id": approver.user_id,
                "name": names.get(approver.user_id),
                "answer": approver.answer,
                "answered_at": approver.answered_at,
                "answer_note": approver.answer_note,
            }
            for approver in approvers
        ],
    }


async def _released_files(
    session: AsyncSession, *, organization_id: UUID, release_node_id: UUID
) -> list[dict[str, object]]:
    """An approved ask's files, once its draft's rows are gone: the release's
    own Check-in, its model and drawing (a slot the draft left empty kept the
    from-revision's), then the related rows standing on it. The release holds
    files by version, so each row's id is its file version's; the model and
    drawing were added by the release, the related rows keep the draft's
    provenance. An empty release holds none (R48)."""

    checkin = (
        await session.execute(
            select(Checkin)
            .join(
                Node,
                (Node.org_id == Checkin.org_id) & (Node.promoted_checkin_id == Checkin.id),
            )
            .where(Node.org_id == organization_id, Node.id == release_node_id)
        )
    ).scalar_one_or_none()
    if checkin is None:
        return []
    rows: list[dict[str, object]] = []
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
            .where(CheckinFile.org_id == organization_id, CheckinFile.checkin_id == checkin.id)
        )
    ).all():
        rows.append(
            {
                "id": version.id,
                "slot": role,
                "file_id": file.id,
                "file_version_id": version.id,
                "file_name": file.name,
                "file_type": file.file_type,
                "version_number": version.version_number,
                "replaced_line": None,
                "added_by": checkin.checked_in_by,
                "size_bytes": version.file_size_bytes,
                "added_at": checkin.checked_in_at,
            }
        )
    for association, version, file in (
        await session.execute(
            select(RelatedFileAssociation, FileVersion, ProjectFile)
            .join(
                FileVersion,
                (FileVersion.org_id == RelatedFileAssociation.org_id)
                & (FileVersion.id == RelatedFileAssociation.file_version_id),
            )
            .join(
                ProjectFile,
                (ProjectFile.org_id == FileVersion.org_id)
                & (ProjectFile.id == FileVersion.file_id),
            )
            .where(
                RelatedFileAssociation.org_id == organization_id,
                RelatedFileAssociation.checkin_id == checkin.id,
                RelatedFileAssociation.removed_at.is_(None),
            )
        )
    ).all():
        rows.append(
            {
                "id": version.id,
                "slot": "related",
                "file_id": file.id,
                "file_version_id": version.id,
                "file_name": file.name,
                "file_type": file.file_type,
                "version_number": version.version_number,
                "replaced_line": None,
                "added_by": association.associated_by,
                "size_bytes": version.file_size_bytes,
                "added_at": association.associated_at,
            }
        )
    # Who added each row, as a draft's rows name them (30-queue B0).
    names = await _names(session, {row["added_by"] for row in rows if row["added_by"]})
    for row in rows:
        row["added_by_name"] = names.get(row["added_by"]) if row["added_by"] else None
    return _in_read_order(rows)


def _in_read_order(rows: list[dict[str, object]]) -> list[dict[str, object]]:
    """The request read's one file order in every state: model, drawing, then
    related rows by file name (the G2 review)."""

    return sorted(
        rows,
        key=lambda row: (
            SLOT_ORDER[str(row["slot"])],
            str(row["file_name"]).casefold(),
            str(row["id"]),
        ),
    )


async def _raised_since(
    session: AsyncSession, *, organization_id: UUID, request: UprevRequest, release_node_id: UUID
) -> list[dict[str, object]]:
    """The Pending window's "Raised since" tiles: open, unarchived Blockers on
    the from-revision raised after the ask's earliest approval, oldest first;
    none before anyone approved (R80; reviews/spec-verify-execution.md
    finding 40). The ask's own send-back Blocker is its `blocker_thread_id`,
    never a tile too. A Blocker with no author in the org (Kyumi's, a
    guest's) reads the name it was written under."""

    earliest = (
        await session.execute(
            select(func.min(UprevApprover.answered_at)).where(
                UprevApprover.org_id == organization_id,
                UprevApprover.request_id == request.id,
                UprevApprover.answer == "approved",
            )
        )
    ).scalar_one()
    if earliest is None:
        return []
    blockers = list(
        (
            await session.execute(
                select(Thread)
                .where(
                    Thread.org_id == organization_id,
                    Thread.release_node_id == release_node_id,
                    Thread.thread_type == "blocker",
                    Thread.status.in_(_OPEN_THREAD_STATUSES),
                    Thread.archived_at.is_(None),
                    Thread.created_at > earliest,
                    Thread.id != blocker_thread_id(request.id),
                )
                .order_by(Thread.created_at, Thread.id)
            )
        ).scalars()
    )
    names = await _names(
        session, {thread.created_by for thread in blockers if thread.created_by is not None}
    )
    return [
        {
            "thread_id": thread.id,
            "title": thread.title,
            "author": thread.created_by,
            "author_name": (
                names.get(thread.created_by)
                if thread.created_by is not None
                else thread.author_display_name
            ),
            "raised_at": thread.created_at,
        }
        for thread in blockers
    ]


async def request_read(
    session: AsyncSession, *, organization_id: UUID, request: UprevRequest
) -> dict[str, object]:
    """One ask as the Pending, Sent back and Review windows read it (20-uprev
    B5; R80, R148, R151): its commands' answer, plus what is still open on
    the from-revision, the files, whether the line moved, and the Blockers
    raised since an approval.

    The files are the draft's own rows while the draft lives (waiting, sent
    back or withdrawn); the release's Check-in once approved; none when the
    draft went without a release. The line moved only matters while the ask
    waits: someone released the number it stored, or above.
    """

    view = await request_view(session, organization_id=organization_id, request=request)
    draft = (
        await session.execute(
            select(Draft).where(Draft.org_id == organization_id, Draft.id == request.draft_id)
        )
    ).scalar_one()
    files: list[dict[str, object]] = []
    if request.state == "approved" and request.released_node_id is not None:
        files = await _released_files(
            session, organization_id=organization_id, release_node_id=request.released_node_id
        )
    elif draft.deleted_at is None:
        files = _in_read_order(
            await draft_files(session, organization_id=organization_id, draft=draft)
        )
    line_moved = None
    if request.state == "pending":
        latest = (
            await _latest_releases(session, organization_id=organization_id, part_ids=[request.part_id])
        ).get(request.part_id)
        releaser = {latest.released_by} if latest is not None and latest.released_by else set()
        # The ask aims at the number it stored at its send, never the draft's.
        line_moved = _line_moved(
            request.target_revision_number, latest, await _names(session, releaser)
        )
    return {
        **view,
        "still_open": await still_open(
            session, organization_id=organization_id, release_node_id=draft.from_release_node_id
        ),
        "files": files,
        # Always null: nothing comes from the base (batch 03, 8 Oct).
        "inherited_model": None,
        "inherited_drawing": None,
        "line_moved": line_moved,
        "raised_since": await _raised_since(
            session,
            organization_id=organization_id,
            request=request,
            release_node_id=draft.from_release_node_id,
        ),
    }
