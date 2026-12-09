"""Draft commands and reads, and Revision 1's file writes (10-drafts B1, B2,
B6; contract sections 4.2, 4.3).

Anyone in the org starts a draft on any node and changes any draft's files
(R39, R154); only its starter and the org owner rename or delete one (R105,
R153). While Revision 1 is open, anyone in the org fills, replaces or takes
off its model and drawing (R165, R223).
Each command is replayed from `version_command_receipts` on a repeated
Idempotency-Key, and answers the draft as it then stands. Everyone in the org
reads every draft and every node's revision record (R39, R82).
"""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from typing import Any, TypeVar
from uuid import UUID

from pydantic_core import to_jsonable_python
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.contracts import VersionedApiError
from app.auth import InteractiveUserPrincipal
from app.authorization.transaction import TransactionPolicyAuthorizer, require_allowed
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.unit_of_work import activate_app_request_executor, principal_transaction
from app.models.drafts import Draft
from app.models.files import Part
from app.repositories.command_receipts import (
    IdempotencyConflict,
    command_replay,
    store_receipt,
)
from app.repositories.product_structure_lock import lock_project_uploads_and_structure
from app.repositories.guest_node_scope import guest_scope
from app.repositories.structure_captures import capture_initial_structure
from app.repositories.drafts import (
    DraftRepositoryError,
    delete_draft,
    delete_draft_file,
    draft_summaries,
    draft_view,
    load_draft,
    load_part,
    lock_draft_for_write,
    put_draft_file,
    rename_draft,
    revision_records,
    share_memberships,
    start_draft,
)
from app.repositories.organization_project import (
    LoadedProjectPolicy,
    OrganizationProjectRepository,
)
from app.repositories.part_membership import (
    PartMembershipRepositoryError,
    put_revision_one_file,
    remove_revision_one_file,
    revision_one_files,
)
from app.schemas.drafts import (
    DraftDeletionProjection,
    DraftProjection,
    PartRevisionsProjection,
    PutDraftFileCommand,
    PutRevisionOneFileCommand,
    RenameDraftCommand,
    RevisionOneFilesProjection,
    StartDraftCommand,
)
from app.services.draft_events import append_draft_changed
from app.services.product_structure_events import emit_product_structure_changed


_T = TypeVar("_T")
_INTENT_KEY = re.compile(r"^[A-Za-z0-9._:-]{1,128}$")
# A lost race is worth a retry: a serialization failure, a deadlock, a lock
# wait past its timeout. Any other driver error is a fault and answers 500.
_RACE_SQLSTATES = frozenset({"40001", "40P01", "55P03"})
_DRAFT_RACE = ("DRAFT_STATE_CONFLICT", "The draft changed. Refresh and try again.")
# A Revision 1 file write raced: no draft is in play (contract section 6).
_REVISION_RACE = ("REVISION_STATE_CONFLICT", "The revision changed. Refresh and try again.")
# The node's own files, never its placement: the rename action of the registry.
_DRAFT_ACTION = "part.edit_members"
# The part read's action: everyone in the org reads every draft (R39).
_READ_ACTION = "files.read"

_MESSAGES = {
    "draft_not_found": "The draft was not found.",
    "part_not_found": "Part not found.",
    "draft_in_review": "The draft is in review. Withdraw it first.",
    "rev1_empty": "Add the model to the node's first revision first.",
    "no_revision": "The node has no revision.",
    "carry_file_invalid": "Bring only the revision's related files.",
    "base_revision_invalid": "Pick one of this node's revisions.",
    "target_taken": "That revision number is taken. Pick a number above the latest revision.",
    "file_not_found": "File not found.",
    "slot_mismatch": "The model slot takes a 3D file and the drawing slot a PDF or image.",
    "draft_file_not_found": "The draft file was not found.",
    "request_not_found": "The up-rev request was not found.",
    "ask_ended": "The up-rev request is no longer pending.",
    # The up-rev commands (20-uprev; contract sections 4.4 and 6).
    "already_pending": "This draft is already sent for approval.",
    "stale_target": "Someone released meanwhile, so this up-rev now releases the next revision.",
    "approver_is_sender": "The sender does not approve their own up-rev.",
    "approver_not_member": "Only people in the organization can approve.",
    "answer_forbidden": "Only the people asked can answer this up-rev.",
    "already_released": "It was released before the send back arrived.",
    "already_answered": "You already answered this up-rev.",
    "file_grouped": "This file already belongs to another node.",
    "fileset_incomplete": "A file on this draft has no complete version.",
    "related_files_remain": (
        "Related files need a model or drawing beside them. Add one, or take the"
        " related files off the draft."
    ),
    # Batch 03 (03g review): a send whose revision would hold no file at all.
    "release_files_empty": "Add the files for this revision, or close to keep the draft.",
    # The release's own guard: one file in two slots of the set it would hold.
    "command_invalid": "The draft holds one file in two slots.",
    # A person removed from the org while their draft start or send waited.
    "not_a_member": "That organization is not available to this account.",
}
# Refusals the contract names keep their code; the rest take the API's own.
_WIRE_CODES = {
    "draft_not_found": "RESOURCE_NOT_FOUND",
    "part_not_found": "RESOURCE_NOT_FOUND",
    "file_not_found": "RESOURCE_NOT_FOUND",
    "draft_file_not_found": "RESOURCE_NOT_FOUND",
    "request_not_found": "RESOURCE_NOT_FOUND",
    "carry_file_invalid": "VALIDATION_ERROR",
    "no_revision": "VALIDATION_ERROR",
    "slot_mismatch": "VALIDATION_ERROR",
    "approver_is_sender": "VALIDATION_ERROR",
    "approver_not_member": "VALIDATION_ERROR",
    "answer_forbidden": "UPREV_ANSWER_FORBIDDEN",
    "file_grouped": "FILE_GROUPED",
    "fileset_incomplete": "FILESET_INCOMPLETE",
    "command_invalid": "VALIDATION_ERROR",
    "not_a_member": "ORG_CONTEXT_NOT_AVAILABLE",
}


# Revision 1's file refusals (B6; contract sections 4.2 and 6).
_REVISION_ONE_REFUSALS: dict[str, tuple[int, str, str]] = {
    "revision_read_only": (
        409,
        "revision_read_only",
        "Only the node's open first revision takes file changes.",
    ),
    "related_files_remain": (
        409,
        "related_files_remain",
        "The revision's related files need a model or drawing beside them. Replace this"
        " file instead, or delete them first.",
    ),
    "file_not_found": (404, "RESOURCE_NOT_FOUND", "File not found."),
    "revision_file_not_found": (404, "RESOURCE_NOT_FOUND", "The file is not on that revision."),
    "slot_mismatch": (422, "VALIDATION_ERROR", _MESSAGES["slot_mismatch"]),
    "fileset_incomplete": (409, "FILESET_INCOMPLETE", "Use the file's current version."),
    "file_grouped": (409, "FILE_GROUPED", "This file already belongs to another node."),
}


def _revision_one_error(error: PartMembershipRepositoryError) -> VersionedApiError:
    status, code, message = _REVISION_ONE_REFUSALS.get(
        error.code, (422, "VALIDATION_ERROR", "The revision file request is invalid.")
    )
    return VersionedApiError(status, code, message)


def draft_refusal(error: DraftRepositoryError) -> VersionedApiError:
    """A drafts repository refusal on the wire, for every caller of its
    internals (the draft routes, a last-place remove)."""
    return VersionedApiError(
        error.status,
        _WIRE_CODES.get(error.code, error.code),
        _MESSAGES.get(error.code, "The draft request was refused."),
        details=error.details or None,
    )


def _fingerprint(kind: str, resource: dict[str, str], payload: dict[str, Any]) -> str:
    encoded = json.dumps(
        {"kind": kind, "resource": resource, "payload": payload},
        ensure_ascii=False,
        separators=(",", ":"),
        sort_keys=True,
    )
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


# The start's keys added in batch 03: left out of the fingerprint while unset,
# so a body sent before them hashes as it did and its receipt replays
# (`services/product_structure/intent.py`'s precedent).
_START_KEYS_SINCE_BATCH_03 = ("from_release_node_id", "to_revision", "name")


def _start_payload(command: StartDraftCommand) -> dict[str, Any]:
    payload = command.model_dump(mode="json")
    for name in _START_KEYS_SINCE_BATCH_03:
        if payload.get(name) is None:
            payload.pop(name, None)
    return payload


def _validate_intent(idempotency_key: str) -> str:
    if not _INTENT_KEY.fullmatch(idempotency_key):
        raise VersionedApiError(
            400, "INVALID_IDEMPOTENCY_KEY", "The Idempotency-Key header is invalid."
        )
    return idempotency_key


class DraftService:
    def __init__(
        self,
        database: RuntimeDatabase,
        *,
        organization_projects: OrganizationProjectRepository | None = None,
        authorizer: TransactionPolicyAuthorizer | None = None,
    ) -> None:
        self._database = database
        self._organization_projects = organization_projects or OrganizationProjectRepository()
        self._authorizer = authorizer or TransactionPolicyAuthorizer()

    async def start(
        self,
        principal: InteractiveUserPrincipal,
        *,
        part_id: UUID,
        command: StartDraftCommand,
        operation_id: UUID,
        idempotency_key: str,
    ) -> DraftProjection:
        """Up-rev: a draft from a picked base revision, aiming at a chosen
        number, named at once, with no files (R39; batch 03)."""

        key = _validate_intent(idempotency_key)
        request_hash = _fingerprint(
            "draft.start", {"part_id": str(part_id)}, _start_payload(command)
        )

        async def operation(session: AsyncSession) -> dict[str, Any]:
            organization_id = self._active_org(principal)
            part = await load_part(session, organization_id=organization_id, part_id=part_id)
            if part is None:
                raise DraftRepositoryError("part_not_found", status=404)
            await lock_project_uploads_and_structure(session, part.project_id)
            policy = await self._authorize(session, principal, part.project_id)
            await activate_app_request_executor(session)
            replayed = await self._replay(session, principal, "draft.start", key, request_hash)
            if replayed is not None:
                return replayed
            # The import owns the master's Revision 1 until it finishes: a
            # draft would freeze it and strand Replace file and Add later.
            if policy.project is not None and policy.project.status == "creating":
                raise VersionedApiError(
                    409, "PROJECT_IMPORTING", "The project is still importing."
                )
            # The starter's membership, `for share` before the node's row, so
            # a removal of the starter and this start queue in one order.
            if principal.user_id not in await share_memberships(
                session, organization_id=organization_id, user_ids=[principal.user_id]
            ):
                raise DraftRepositoryError("not_a_member", status=403)
            locked = await load_part(
                session, organization_id=organization_id, part_id=part_id, lock=True
            )
            if locked is None:
                raise DraftRepositoryError("part_not_found", status=404)
            await capture_initial_structure(session, organization_id=organization_id, part=locked)
            # `carry_file_ids` is ignored: nothing comes from the base (8 Oct).
            draft = await start_draft(
                session,
                organization_id=organization_id,
                part=locked,
                actor_user_id=principal.user_id,
                now=datetime.now(UTC),
                from_release_node_id=command.from_release_node_id,
                to_revision=command.to_revision,
                name=command.name,
            )
            return await self._answer(
                session, principal, draft, "draft.start", key, request_hash, operation_id,
                event="started",
            )

        return DraftProjection.model_validate(await self._run(principal, operation))

    async def rename(
        self,
        principal: InteractiveUserPrincipal,
        *,
        draft_id: UUID,
        command: RenameDraftCommand,
        operation_id: UUID,
        idempotency_key: str,
    ) -> DraftProjection:
        """Name a draft; refused while it is in review (R29, R117, R153)."""

        key = _validate_intent(idempotency_key)
        request_hash = _fingerprint(
            "draft.rename", {"draft_id": str(draft_id)}, command.model_dump(mode="json")
        )

        async def operation(session: AsyncSession) -> dict[str, Any]:
            draft = await self._visible_draft(session, principal, draft_id)
            policy = await self._authorize(session, principal, draft.project_id)
            self._require_starter_or_owner(policy, principal, draft, "rename")
            await activate_app_request_executor(session)
            replayed = await self._replay(session, principal, "draft.rename", key, request_hash)
            if replayed is not None:
                return replayed
            _part, locked = await lock_draft_for_write(
                session, organization_id=draft.org_id, draft_id=draft_id
            )
            await rename_draft(session, draft=locked, name=command.name, now=datetime.now(UTC))
            return await self._answer(
                session, principal, locked, "draft.rename", key, request_hash, operation_id,
                event="renamed",
            )

        return DraftProjection.model_validate(await self._run(principal, operation))

    async def delete(
        self,
        principal: InteractiveUserPrincipal,
        *,
        draft_id: UUID,
        operation_id: UUID,
        idempotency_key: str,
    ) -> DraftDeletionProjection:
        """Delete a draft, withdrawing its ask first when it is in review (R155)."""

        key = _validate_intent(idempotency_key)
        request_hash = _fingerprint("draft.delete", {"draft_id": str(draft_id)}, {})

        async def operation(session: AsyncSession) -> dict[str, Any]:
            organization_id = self._active_org(principal)
            # A retry after the delete finds the tombstone, is authorized on it
            # and replays its receipt.
            draft = await load_draft(
                session, organization_id=organization_id, draft_id=draft_id, include_deleted=True
            )
            if draft is None:
                raise DraftRepositoryError("draft_not_found", status=404)
            policy = await self._authorize(session, principal, draft.project_id)
            self._require_starter_or_owner(policy, principal, draft, "delete")
            await activate_app_request_executor(session)
            replayed = await self._replay(session, principal, "draft.delete", key, request_hash)
            if replayed is not None:
                return replayed
            if draft.deleted_at is not None:
                raise DraftRepositoryError("draft_not_found", status=404)
            deleted = await delete_draft(
                session,
                organization_id=organization_id,
                draft_id=draft_id,
                by=principal.user_id,
                operation_id=operation_id,
            )
            result = to_jsonable_python(
                {
                    "draft_id": deleted.draft.id,
                    "withdrawn_request_id": deleted.withdrawn_request_id,
                }
            )
            await store_receipt(
                session,
                actor_user_id=principal.user_id,
                command_kind="draft.delete",
                idempotency_key=key,
                organization_id=organization_id,
                operation_id=operation_id,
                request_hash=request_hash,
                project_id=deleted.draft.project_id,
                result=result,
            )
            return result

        return DraftDeletionProjection.model_validate(await self._run(principal, operation))

    async def put_file(
        self,
        principal: InteractiveUserPrincipal,
        *,
        draft_id: UUID,
        slot: str,
        command: PutDraftFileCommand,
        operation_id: UUID,
        idempotency_key: str,
    ) -> DraftProjection:
        """Replace the model or drawing, or add a related row (R37, R154,
        R186). Only a related row takes a kind (R336)."""

        if command.classification is not None and slot != "related":
            raise VersionedApiError(
                422, "VALIDATION_ERROR", "Only a related file has a classification."
            )
        key = _validate_intent(idempotency_key)
        request_hash = _fingerprint(
            "draft.file.put",
            {"draft_id": str(draft_id), "slot": slot},
            command.model_dump(mode="json"),
        )

        async def operation(session: AsyncSession) -> dict[str, Any]:
            draft = await self._visible_draft(session, principal, draft_id)
            await self._authorize(session, principal, draft.project_id)
            await activate_app_request_executor(session)
            replayed = await self._replay(session, principal, "draft.file.put", key, request_hash)
            if replayed is not None:
                return replayed
            _part, locked = await lock_draft_for_write(
                session, organization_id=draft.org_id, draft_id=draft_id
            )
            await put_draft_file(
                session,
                organization_id=draft.org_id,
                draft=locked,
                slot=slot,
                file_version_id=command.file_version_id,
                replaced_line=command.replaced_line,
                classification=command.classification,
                actor_user_id=principal.user_id,
                now=datetime.now(UTC),
            )
            return await self._answer(
                session, principal, locked, "draft.file.put", key, request_hash, operation_id,
                event="files_changed",
            )

        return DraftProjection.model_validate(await self._run(principal, operation))

    async def delete_file(
        self,
        principal: InteractiveUserPrincipal,
        *,
        draft_id: UUID,
        row_id: UUID,
        operation_id: UUID,
        idempotency_key: str,
    ) -> DraftProjection:
        """Take one file row off a draft; the file version stays (R72, R164)."""

        key = _validate_intent(idempotency_key)
        request_hash = _fingerprint(
            "draft.file.delete", {"draft_id": str(draft_id), "row_id": str(row_id)}, {}
        )

        async def operation(session: AsyncSession) -> dict[str, Any]:
            draft = await self._visible_draft(session, principal, draft_id)
            await self._authorize(session, principal, draft.project_id)
            await activate_app_request_executor(session)
            replayed = await self._replay(
                session, principal, "draft.file.delete", key, request_hash
            )
            if replayed is not None:
                return replayed
            _part, locked = await lock_draft_for_write(
                session, organization_id=draft.org_id, draft_id=draft_id
            )
            await delete_draft_file(
                session,
                organization_id=draft.org_id,
                draft=locked,
                row_id=row_id,
                now=datetime.now(UTC),
            )
            return await self._answer(
                session, principal, locked, "draft.file.delete", key, request_hash, operation_id,
                event="files_changed",
            )

        return DraftProjection.model_validate(await self._run(principal, operation))

    async def get(
        self, principal: InteractiveUserPrincipal, *, draft_id: UUID
    ) -> DraftProjection:
        """The draft read: files, the note seed, what is still open on the
        from-revision and whether the line moved (R37, R72, R151)."""

        async def operation(session: AsyncSession) -> dict[str, Any]:
            draft = await self._visible_draft(session, principal, draft_id)
            await self._authorize(session, principal, draft.project_id, _READ_ACTION,
                target={"part_id": draft.part_id, "draft_id": draft.id})
            projection = await draft_view(session, organization_id=draft.org_id, draft=draft)
            if guest_scope(session) is not None:
                # Approval workflows and later releases are outside a shared
                # draft. File rows have already passed the exact-version ORM filter.
                projection.update(line_moved=None, pending_request_id=None,
                    sent_back_request_id=None, file_count=len(projection["files"]))
            return projection

        return DraftProjection.model_validate(await self._run(principal, operation))

    async def revisions(
        self, principal: InteractiveUserPrincipal, *, part_id: UUID
    ) -> PartRevisionsProjection:
        """The node's released revisions with their record, newest first, and
        its live drafts, in review included (contract section 4.2)."""

        async def operation(session: AsyncSession) -> dict[str, Any]:
            organization_id = self._active_org(principal)
            part = await load_part(session, organization_id=organization_id, part_id=part_id)
            if part is None:
                raise DraftRepositoryError("part_not_found", status=404)
            await self._authorize(session, principal, part.project_id, _READ_ACTION,
                target={"part_id": part.id})
            projection = {
                "part_id": part_id,
                "revisions": await revision_records(
                    session, organization_id=organization_id, part_id=part_id
                ),
                "drafts": await draft_summaries(
                    session, organization_id=organization_id, part_id=part_id
                ),
            }
            scope = guest_scope(session)
            if scope is not None:
                released = {UUID(str(item["release_node_id"])) for item in scope.occurrences
                    if str(item["part_id"]) == str(part.id) and not item.get("draft_id")}
                projection["revisions"] = [row for row in projection["revisions"]
                    if row["release_node_id"] in released]
                for row in projection["revisions"]:
                    row.update(from_revision=None, files_editable=False, approved_by=[])
                    session.info.setdefault("kyumi.guest_node_checks", []).append(
                        (part.project_id, {"part_id": part.id,
                            "release_node_id": row["release_node_id"]}, _READ_ACTION)
                    )
                for row in projection["drafts"]:
                    row.update(line_moved=None, sent_back_request_id=None)
                    session.info.setdefault("kyumi.guest_node_checks", []).append(
                        (part.project_id, {"part_id": part.id, "draft_id": row["id"]}, _READ_ACTION)
                    )
            return projection

        return PartRevisionsProjection.model_validate(await self._run(principal, operation))

    async def put_revision_one_file(
        self,
        principal: InteractiveUserPrincipal,
        *,
        part_id: UUID,
        revision_number: int,
        command: PutRevisionOneFileCommand,
        operation_id: UUID,
        idempotency_key: str,
    ) -> RevisionOneFilesProjection:
        """Fill or replace the first revision's model or drawing while no
        draft is on the node and nothing has been released since (R165, R196,
        R223, R239). The path's number is the node's own first number, which
        is 1 unless it was born at another (R334)."""

        key = _validate_intent(idempotency_key)
        request_hash = _fingerprint(
            "revision1.file.put",
            {"part_id": str(part_id), "revision_number": revision_number},
            command.model_dump(mode="json"),
        )

        async def operation(session: AsyncSession) -> dict[str, Any]:
            organization_id = self._active_org(principal)
            part = await load_part(session, organization_id=organization_id, part_id=part_id)
            if part is None:
                raise DraftRepositoryError("part_not_found", status=404)
            await self._authorize(session, principal, part.project_id)
            await activate_app_request_executor(session)
            replayed = await self._replay(
                session, principal, "revision1.file.put", key, request_hash
            )
            if replayed is not None:
                return replayed
            locked = await load_part(
                session, organization_id=organization_id, part_id=part_id, lock=True
            )
            if locked is None:
                raise DraftRepositoryError("part_not_found", status=404)
            changed = await put_revision_one_file(
                session,
                organization_id=organization_id,
                part=locked,
                slot=command.slot,
                file_version_id=command.file_version_id,
                actor_user_id=principal.user_id,
                expected_number=revision_number,
            )
            return await self._revision_one_answer(
                session,
                principal,
                locked,
                "revision1.file.put",
                key,
                request_hash,
                operation_id,
                changed=changed,
            )

        return RevisionOneFilesProjection.model_validate(
            await self._run(principal, operation, race=_REVISION_RACE)
        )

    async def delete_revision_one_file(
        self,
        principal: InteractiveUserPrincipal,
        *,
        part_id: UUID,
        revision_number: int,
        file_id: UUID,
        operation_id: UUID,
        idempotency_key: str,
    ) -> RevisionOneFilesProjection:
        """Take a file off the node's first revision while it is open (R223):
        the membership goes, the file and every version stay."""

        key = _validate_intent(idempotency_key)
        request_hash = _fingerprint(
            "revision1.file.delete",
            {
                "part_id": str(part_id),
                "revision_number": revision_number,
                "file_id": str(file_id),
            },
            {},
        )

        async def operation(session: AsyncSession) -> dict[str, Any]:
            organization_id = self._active_org(principal)
            part = await load_part(session, organization_id=organization_id, part_id=part_id)
            if part is None:
                raise DraftRepositoryError("part_not_found", status=404)
            await self._authorize(session, principal, part.project_id)
            await activate_app_request_executor(session)
            replayed = await self._replay(
                session, principal, "revision1.file.delete", key, request_hash
            )
            if replayed is not None:
                return replayed
            locked = await load_part(
                session, organization_id=organization_id, part_id=part_id, lock=True
            )
            if locked is None:
                raise DraftRepositoryError("part_not_found", status=404)
            changed = await remove_revision_one_file(
                session,
                organization_id=organization_id,
                part=locked,
                file_id=file_id,
                actor_user_id=principal.user_id,
                expected_number=revision_number,
            )
            return await self._revision_one_answer(
                session,
                principal,
                locked,
                "revision1.file.delete",
                key,
                request_hash,
                operation_id,
                changed=changed,
            )

        return RevisionOneFilesProjection.model_validate(
            await self._run(principal, operation, race=_REVISION_RACE)
        )

    @staticmethod
    async def _revision_one_answer(
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        part: Part,
        kind: str,
        key: str,
        request_hash: str,
        operation_id: UUID,
        *,
        changed: bool,
    ) -> dict[str, Any]:
        if changed:
            # Every reader of the node refetches: the structure read and the
            # side card carry Revision 1's files (R157; contract section 5).
            await emit_product_structure_changed(
                session,
                org_id=part.org_id,
                project_id=part.project_id,
                actor_user_id=principal.user_id,
                operation_id=operation_id,
                receipt_identity=f"revision-one:{part.id}:{kind}:{operation_id}",
                kind="files_changed",
            )
        result = to_jsonable_python(
            await revision_one_files(session, organization_id=part.org_id, part=part)
        )
        await store_receipt(
            session,
            actor_user_id=principal.user_id,
            command_kind=kind,
            idempotency_key=key,
            organization_id=part.org_id,
            operation_id=operation_id,
            request_hash=request_hash,
            project_id=part.project_id,
            result=result,
        )
        return result

    async def _run(
        self,
        principal: InteractiveUserPrincipal,
        operation: Callable[[AsyncSession], Awaitable[_T]],
        *,
        race: tuple[str, str] = _DRAFT_RACE,
    ) -> _T:
        try:
            async with principal_transaction(self._database, principal) as session:
                return await operation(session)
        except VersionedApiError:
            raise
        except DraftRepositoryError as error:
            raise draft_refusal(error) from error
        except PartMembershipRepositoryError as error:
            raise _revision_one_error(error) from error
        except IdempotencyConflict as error:
            raise VersionedApiError(
                409,
                "IDEMPOTENCY_CONFLICT",
                "That command key was already used for a different request.",
            ) from error
        except RuntimeDatabaseError as error:
            raise VersionedApiError(
                503, "DRAFTS_UNAVAILABLE", "Drafts are unavailable. Try again."
            ) from error
        except DBAPIError as error:
            if getattr(error.orig, "sqlstate", None) not in _RACE_SQLSTATES:
                raise
            raise VersionedApiError(409, *race) from error

    @staticmethod
    def _active_org(principal: InteractiveUserPrincipal) -> UUID:
        if principal.requested_org_id is None:
            raise VersionedApiError(
                403,
                "ORG_CONTEXT_NOT_AVAILABLE",
                "That organization is not available to this account.",
            )
        return principal.requested_org_id

    async def _visible_draft(
        self, session: AsyncSession, principal: InteractiveUserPrincipal, draft_id: UUID
    ) -> Draft:
        draft = await load_draft(
            session, organization_id=self._active_org(principal), draft_id=draft_id
        )
        if draft is None:
            raise DraftRepositoryError("draft_not_found", status=404)
        return draft

    async def _authorize(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        project_id: UUID,
        action: str = _DRAFT_ACTION,
        *,
        target: dict | None = None,
    ) -> LoadedProjectPolicy:
        policy = await self._organization_projects.load_project_policy(
            session, principal, project_id, action, guest_scope=target or False
        )
        require_allowed(await self._authorizer.evaluate_in_transaction(session, policy.request))
        return policy

    @staticmethod
    def _require_starter_or_owner(
        policy: LoadedProjectPolicy,
        principal: InteractiveUserPrincipal,
        draft: Draft,
        verb: str,
    ) -> None:
        """Rename and Delete are the starter's and the org owner's, and nobody
        else's (R105, R153; contract section 6)."""

        if draft.created_by != principal.user_id and policy.request.roles.org_role_key != "org.owner":
            raise VersionedApiError(
                403,
                f"DRAFT_{verb.upper()}_FORBIDDEN",
                f"Only the starter or the org owner can {verb} this draft.",
            )

    @staticmethod
    async def _replay(
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        kind: str,
        key: str,
        request_hash: str,
    ) -> dict[str, Any] | None:
        return await command_replay(
            session,
            actor_user_id=principal.user_id,
            command_kind=kind,
            idempotency_key=key,
            request_hash=request_hash,
        )

    @staticmethod
    async def _answer(
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        draft: Draft,
        kind: str,
        key: str,
        request_hash: str,
        operation_id: UUID,
        *,
        event: str,
    ) -> dict[str, Any]:
        # Reported inside the command's transaction, so everyone sees it live (R157).
        await append_draft_changed(
            session,
            org_id=draft.org_id,
            project_id=draft.project_id,
            part_id=draft.part_id,
            draft_id=draft.id,
            kind=event,
            actor_user_id=principal.user_id,
            operation_id=operation_id,
        )
        result = to_jsonable_python(
            await draft_view(session, organization_id=draft.org_id, draft=draft)
        )
        await store_receipt(
            session,
            actor_user_id=principal.user_id,
            command_kind=kind,
            idempotency_key=key,
            organization_id=draft.org_id,
            operation_id=operation_id,
            request_hash=request_hash,
            project_id=draft.project_id,
            result=result,
        )
        return result
