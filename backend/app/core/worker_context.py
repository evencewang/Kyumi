from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any
from uuid import UUID

from sqlalchemy import text


_SET_CONTEXT = text(
    """
    select
      set_config('app.worker_kind', :worker_kind, true),
      set_config('app.worker_operation', :operation, true),
      set_config('app.worker_id', :worker_id, true),
      set_config('app.worker_org_id', :organization_id, true),
      set_config('app.worker_job_id', :job_id, true),
      set_config('app.worker_project_id', :project_id, true),
      set_config('app.worker_file_version_id', :file_version_id, true),
      set_config('app.worker_lease_token', :lease_token, true)
    """
)
_SET_LEGACY_CONTEXT = text("select set_config(:name, :value, true)")


@dataclass(frozen=True)
class WorkerLeaseContext:
    """Immutable scope returned by one atomic worker claim."""

    worker_kind: str
    worker_id: str
    organization_id: UUID
    job_id: str
    lease_token: UUID
    project_id: UUID | None = None
    file_version_id: UUID | None = None


async def apply_worker_lease_context(
    session: Any,
    context: WorkerLeaseContext,
    *,
    operation: str,
    legacy_settings: Mapping[str, str] | None = None,
) -> None:
    """Apply a transaction-local lease scope; pooled sessions cannot retain it."""

    if not session.in_transaction():
        raise RuntimeError("Worker context requires an active transaction.")
    await session.execute(
        _SET_CONTEXT,
        {
            "worker_kind": context.worker_kind,
            "operation": operation,
            "worker_id": context.worker_id,
            "organization_id": str(context.organization_id),
            "job_id": context.job_id,
            "project_id": str(context.project_id) if context.project_id else "",
            "file_version_id": (
                str(context.file_version_id) if context.file_version_id else ""
            ),
            "lease_token": str(context.lease_token),
        },
    )
    for name, value in (legacy_settings or {}).items():
        if not name.startswith("app."):
            raise ValueError("Worker compatibility settings must use the app namespace.")
        await session.execute(_SET_LEGACY_CONTEXT, {"name": name, "value": value})
