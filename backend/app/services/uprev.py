"""Up-rev commands and the request read (20-uprev B1 to B5; contract
section 4.4).

Anyone in the org sends any open draft and withdraws any pending ask; only the
people asked answer it (R42, R43, R52, R113). Each command is replayed from
`version_command_receipts` on a repeated Idempotency-Key, which also answers a
double click, and answers the ask as it then stands. The drafts module's
refusals, race code and action judge them, as they judge every draft command.
Everyone in the org reads every ask (principle 15).
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from pydantic_core import to_jsonable_python
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import InteractiveUserPrincipal
from app.core.product_analytics import RevisionWithdrawn, defer_product_event, whole_seconds
from app.core.unit_of_work import activate_app_request_executor
from app.models.drafts import UprevRequest
from app.repositories.command_receipts import store_receipt
from app.repositories.drafts import (
    DraftRepositoryError,
    load_draft,
    load_part,
    withdraw_request,
)
from app.repositories.uprev import (
    approve_request,
    request_read,
    request_view,
    send_back_request,
    send_draft,
)
from app.schemas.uprev import (
    SendBackCommand,
    SendDraftCommand,
    UprevRequestProjection,
    UprevRequestReadProjection,
)
from app.repositories.product_structure_lock import lock_project_uploads_and_structure
from app.services.drafts import _READ_ACTION, DraftService, _fingerprint, _validate_intent


class UprevService(DraftService):
    async def send(
        self,
        principal: InteractiveUserPrincipal,
        *,
        draft_id: UUID,
        command: SendDraftCommand,
        operation_id: UUID,
        idempotency_key: str,
    ) -> UprevRequestProjection:
        """Send an open draft for approval by the people picked (R42, R43)."""

        key = _validate_intent(idempotency_key)
        request_hash = _fingerprint(
            "uprev.send", {"draft_id": str(draft_id)}, command.model_dump(mode="json")
        )

        async def operation(session: AsyncSession) -> dict[str, Any]:
            organization_id = self._active_org(principal)
            # A retry after a release finds the draft gone, is authorized on
            # its tombstone and replays its receipt.
            draft = await load_draft(
                session, organization_id=organization_id, draft_id=draft_id, include_deleted=True
            )
            if draft is None:
                raise DraftRepositoryError("draft_not_found", status=404)
            await lock_project_uploads_and_structure(session, draft.project_id)
            await self._authorize(session, principal, draft.project_id)
            await activate_app_request_executor(session)
            replayed = await self._replay(session, principal, "uprev.send", key, request_hash)
            if replayed is not None:
                return replayed
            if draft.deleted_at is not None:
                raise DraftRepositoryError("draft_not_found", status=404)
            request = await send_draft(
                session,
                organization_id=organization_id,
                draft_id=draft_id,
                note=command.note,
                approver_ids=command.approver_ids,
                to_revision=command.to_revision,
                sender=principal.user_id,
                now=datetime.now(UTC),
                operation_id=operation_id,
            )
            return await self._request_answer(
                session, principal, request, "uprev.send", key, request_hash, operation_id
            )

        return UprevRequestProjection.model_validate(await self._run(principal, operation))

    async def approve(
        self,
        principal: InteractiveUserPrincipal,
        *,
        request_id: UUID,
        operation_id: UUID,
        idempotency_key: str,
    ) -> UprevRequestProjection:
        """Approve as a person asked; the last approval releases (R24, R43)."""

        key = _validate_intent(idempotency_key)
        request_hash = _fingerprint("uprev.approve", {"request_id": str(request_id)}, {})

        async def operation(session: AsyncSession) -> dict[str, Any]:
            request = await self._visible_request(session, principal, request_id)
            await lock_project_uploads_and_structure(session, request.project_id)
            await self._authorize(session, principal, request.project_id)
            await activate_app_request_executor(session)
            replayed = await self._replay(session, principal, "uprev.approve", key, request_hash)
            if replayed is not None:
                return replayed
            answered = await approve_request(
                session,
                organization_id=request.org_id,
                request_id=request_id,
                approver=principal.user_id,
                now=datetime.now(UTC),
                operation_id=operation_id,
            )
            return await self._request_answer(
                session, principal, answered, "uprev.approve", key, request_hash, operation_id
            )

        return UprevRequestProjection.model_validate(await self._run(principal, operation))

    async def send_back(
        self,
        principal: InteractiveUserPrincipal,
        *,
        request_id: UUID,
        command: SendBackCommand,
        operation_id: UUID,
        idempotency_key: str,
    ) -> UprevRequestProjection:
        """Send back as a person asked: the ask ends and a Blocker carries
        the note (R36, R47)."""

        key = _validate_intent(idempotency_key)
        request_hash = _fingerprint(
            "uprev.send_back", {"request_id": str(request_id)}, command.model_dump(mode="json")
        )

        async def operation(session: AsyncSession) -> dict[str, Any]:
            request = await self._visible_request(session, principal, request_id)
            await self._authorize(session, principal, request.project_id)
            await activate_app_request_executor(session)
            replayed = await self._replay(session, principal, "uprev.send_back", key, request_hash)
            if replayed is not None:
                return replayed
            ended = await send_back_request(
                session,
                organization_id=request.org_id,
                request_id=request_id,
                by=principal.user_id,
                note=command.note,
                severity=command.severity,
                now=datetime.now(UTC),
                operation_id=operation_id,
            )
            return await self._request_answer(
                session, principal, ended, "uprev.send_back", key, request_hash, operation_id
            )

        return UprevRequestProjection.model_validate(await self._run(principal, operation))

    async def withdraw(
        self,
        principal: InteractiveUserPrincipal,
        *,
        request_id: UUID,
        operation_id: UUID,
        idempotency_key: str,
    ) -> UprevRequestProjection:
        """Withdraw a pending ask, by anyone in the org, after one confirm on
        the client (R10, R79, R113). The state change, the approvers' rows,
        the Activity line and the events are `withdraw_request`'s; the
        analytics event is this command's alone, so an ask ended by a
        person's removal or a draft's deletion sends none
        (refine-product-analytics D7)."""

        key = _validate_intent(idempotency_key)
        request_hash = _fingerprint("uprev.withdraw", {"request_id": str(request_id)}, {})

        async def operation(session: AsyncSession) -> dict[str, Any]:
            request = await self._visible_request(session, principal, request_id)
            await self._authorize(session, principal, request.project_id)
            await activate_app_request_executor(session)
            replayed = await self._replay(session, principal, "uprev.withdraw", key, request_hash)
            if replayed is not None:
                return replayed
            withdrawn = await withdraw_request(
                session,
                organization_id=request.org_id,
                request_id=request_id,
                by=principal.user_id,
                reason="withdrawn",
                now=datetime.now(UTC),
                operation_id=operation_id,
            )
            defer_product_event(
                session,
                RevisionWithdrawn(
                    org_id=withdrawn.org_id,
                    actor_user_id=withdrawn.closed_by,
                    project_id=withdrawn.project_id,
                    request_id=withdrawn.id,
                    by_sender=withdrawn.sent_by == withdrawn.closed_by,
                    seconds_since_sent=whole_seconds(withdrawn.sent_at, withdrawn.closed_at),
                ),
            )
            return await self._request_answer(
                session, principal, withdrawn, "uprev.withdraw", key, request_hash, operation_id
            )

        return UprevRequestProjection.model_validate(await self._run(principal, operation))

    async def get(
        self, principal: InteractiveUserPrincipal, *, request_id: UUID
    ) -> UprevRequestReadProjection:
        """The ask as the Pending, Sent back and Review windows read it (R80,
        R148, R151). An ask on a removed node reads as gone."""

        async def operation(session: AsyncSession) -> dict[str, Any]:
            request = await self._visible_request(session, principal, request_id)
            await self._authorize(session, principal, request.project_id, _READ_ACTION)
            if await load_part(
                session, organization_id=request.org_id, part_id=request.part_id
            ) is None:
                raise DraftRepositoryError("request_not_found", status=404)
            return await request_read(session, organization_id=request.org_id, request=request)

        return UprevRequestReadProjection.model_validate(await self._run(principal, operation))

    async def _visible_request(
        self, session: AsyncSession, principal: InteractiveUserPrincipal, request_id: UUID
    ) -> UprevRequest:
        request = (
            await session.execute(
                select(UprevRequest).where(
                    UprevRequest.org_id == self._active_org(principal),
                    UprevRequest.id == request_id,
                )
            )
        ).scalar_one_or_none()
        if request is None:
            raise DraftRepositoryError("request_not_found", status=404)
        return request

    @staticmethod
    async def _request_answer(
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        request: UprevRequest,
        kind: str,
        key: str,
        request_hash: str,
        operation_id: UUID,
    ) -> dict[str, Any]:
        result = to_jsonable_python(
            await request_view(session, organization_id=request.org_id, request=request)
        )
        await store_receipt(
            session,
            actor_user_id=principal.user_id,
            command_kind=kind,
            idempotency_key=key,
            organization_id=request.org_id,
            operation_id=operation_id,
            request_hash=request_hash,
            project_id=request.project_id,
            result=result,
        )
        return result
