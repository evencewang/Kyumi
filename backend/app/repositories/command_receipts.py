"""Idempotent command replay, in one place.

Every part command carries an `Idempotency-Key`. A retry — a dropped
connection, a double-clicked button, a client that reconnects mid-write — must
return the first answer rather than doing the work a second time. `command_replay`
is the lookup and `store_receipt` is the write. A command that writes rows
without both is a command whose retry duplicates them.

The advisory lock is what stops two concurrent retries from both missing the
receipt and both writing. It is a lock protecting a guard rather than logic,
which is why it stays in SQL.

There is one implementation because four commands must agree on the key, on
comparing the request hash, and on what a mismatch means. Each caller maps
`IdempotencyConflict` onto its own repository error, so every route still
answers with the code it documents.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.files import VersionCommandReceipt


class IdempotencyConflict(RuntimeError):
    """The key was already used, for a *different* request."""


async def command_replay(
    session: AsyncSession,
    *,
    actor_user_id: UUID,
    command_kind: str,
    idempotency_key: str,
    request_hash: str,
) -> dict[str, Any] | None:
    """The stored answer for this key, or None if this is the first attempt.

    Raises `IdempotencyConflict` when the key was reused for different
    arguments — a client bug worth reporting rather than silently answering
    with someone else's result.
    """
    await session.execute(
        text("select pg_advisory_xact_lock(hashtextextended(:key, 0))"),
        {"key": f"part-command:{actor_user_id}:{command_kind}:{idempotency_key}"},
    )
    receipt = (
        await session.execute(
            select(VersionCommandReceipt).where(
                VersionCommandReceipt.actor_user_id == actor_user_id,
                VersionCommandReceipt.command_kind == command_kind,
                VersionCommandReceipt.idempotency_key == idempotency_key,
            )
        )
    ).scalar_one_or_none()
    if receipt is None:
        return None
    if receipt.request_hash != request_hash:
        raise IdempotencyConflict(command_kind)
    return dict(receipt.result)


async def store_receipt(
    session: AsyncSession,
    *,
    actor_user_id: UUID,
    command_kind: str,
    idempotency_key: str,
    organization_id: UUID,
    operation_id: UUID,
    request_hash: str,
    project_id: UUID,
    result: dict[str, Any],
) -> None:
    """Record the answer, so the retry after this one is free."""
    session.add(
        VersionCommandReceipt(
            actor_user_id=actor_user_id,
            command_kind=command_kind,
            idempotency_key=idempotency_key,
            org_id=organization_id,
            operation_id=operation_id,
            request_hash=request_hash,
            project_id=project_id,
            result=result,
        )
    )
    await session.flush()
