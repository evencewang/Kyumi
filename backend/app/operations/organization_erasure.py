from __future__ import annotations

import argparse
import asyncio
import json
import os
from collections import defaultdict
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, Protocol
from uuid import UUID

from sqlalchemy import text

from app.core.config import get_settings
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseConfig
from app.services.supabase_storage import SupabaseStorageService
from app.operations.issue_upload_cleanup import IssueUploadCleanupService, StorageClearancePending


_INVENTORY = text(
    "select private.organization_erasure_inventory(cast(:organization_id as uuid))"
)
_BEGIN = text(
    """
    select private.begin_organization_erasure(
      cast(:organization_id as uuid), cast(:operation_id as uuid),
      cast(:fence_token as uuid)
    )
    """
)
_PREPARE = text(
    """
    select private.prepare_organization_erasure(
      cast(:organization_id as uuid), cast(:operation_id as uuid),
      cast(:fence_token as uuid)
    )
    """
)
_ACK_STORAGE = text(
    """
    select private.acknowledge_organization_erasure_storage(
      cast(:organization_id as uuid), cast(:operation_id as uuid),
      cast(:fence_token as uuid)
    )
    """
)
_ACK_BACKUP = text(
    """
    select private.acknowledge_organization_erasure_backup(
      cast(:organization_id as uuid), cast(:operation_id as uuid),
      cast(:fence_token as uuid), :clearance_reference
    )
    """
)
_FINALIZE = text(
    """
    select private.finalize_organization_erasure(
      cast(:organization_id as uuid), cast(:operation_id as uuid),
      cast(:fence_token as uuid)
    )
    """
)


class BackupLifecycleGate(Protocol):
    async def clearance_reference(
        self, *, organization_id: UUID, operation_id: UUID
    ) -> str | None: ...


class ErasureStorage(Protocol):
    def remove_from_bucket(self, bucket: str, paths: list[str]) -> None: ...


class QueryCachePurger(Protocol):
    """Purges one organization from every geometry query service instance's caches."""

    async def purge(self, *, organization_id: UUID) -> Mapping[str, Any]: ...


@dataclass(frozen=True, slots=True)
class StaticBackupLifecycleGate:
    """Adapter for a provider-verified, externally issued clearance reference."""

    reference: str | None

    async def clearance_reference(
        self, *, organization_id: UUID, operation_id: UUID
    ) -> str | None:
        del organization_id, operation_id
        return self.reference.strip() if self.reference and self.reference.strip() else None


@dataclass(frozen=True, slots=True)
class OrganizationErasureCommand:
    organization_id: UUID
    operation_id: UUID
    fence_token: UUID

    def parameters(self) -> dict[str, str]:
        return {
            "organization_id": str(self.organization_id),
            "operation_id": str(self.operation_id),
            "fence_token": str(self.fence_token),
        }


class BackupClearancePending(RuntimeError):
    """The organization remains quiesced and resumable; success was not reported."""


class QueryCachePurgePending(RuntimeError):
    """The geometry query service has not acknowledged the purge on every instance. Like
    BackupClearancePending, the organization remains quiesced and a rerun with the same
    operation and fence ids resumes."""


@dataclass(frozen=True, slots=True)
class SkippedQueryCachePurge:
    """`--no-query-service`: only for an environment where the query service was never deployed.
    The choice is recorded in the erasure result."""

    async def purge(self, *, organization_id: UUID) -> Mapping[str, Any]:
        del organization_id
        return {"skipped": True, "reason": "no-query-service"}


@dataclass(frozen=True, slots=True)
class UnconfiguredQueryCachePurge:
    """No CAD_QUERY_SERVICE_URL or CAD_QUERY_HMAC_SECRET: erasure stops at the purge step."""

    async def purge(self, *, organization_id: UUID) -> Mapping[str, Any]:
        del organization_id
        raise QueryCachePurgePending(
            "The geometry query service purge is not configured (CAD_QUERY_SERVICE_URL, "
            "CAD_QUERY_HMAC_SECRET); the organization remains quiesced."
        )


class OrganizationErasureService:
    """Sequence the system-only erasure kernel without owning domain authz."""

    def __init__(
        self,
        database: RuntimeDatabase,
        storage: ErasureStorage,
        backup_gate: BackupLifecycleGate,
        *,
        query_cache_purger: QueryCachePurger,
        storage_batch_size: int = 100,
        upload_clearance: IssueUploadCleanupService | None = None,
    ) -> None:
        self._database = database
        self._storage = storage
        self._upload_clearance = upload_clearance
        self._backup_gate = backup_gate
        self._query_cache_purger = query_cache_purger
        self._storage_batch_size = max(1, min(storage_batch_size, 1000))

    async def inventory(self, organization_id: UUID) -> dict[str, Any]:
        return await self._json_call(
            _INVENTORY, {"organization_id": str(organization_id)}
        )

    async def erase(self, command: OrganizationErasureCommand) -> dict[str, Any]:
        parameters = command.parameters()
        initial_inventory = await self.inventory(command.organization_id)
        if initial_inventory.get("organization_exists") is False:
            if initial_inventory.get("storage_objects"):
                raise ValueError(
                    "Organization is absent but its Storage inventory is not empty."
                )
            return {
                "organization_id": str(command.organization_id),
                "erased": True,
                "already_absent": True,
            }
        await self._json_call(_BEGIN, parameters)
        prepared = await self._json_call(_PREPARE, parameters)
        if prepared.get("issue_upload_keys"):
            if self._upload_clearance is None:
                raise StorageClearancePending("Staged uploads require verified provider clearance before erasure.")
            await self._upload_clearance.clear_erasure(command.organization_id, command.operation_id, command.fence_token)
        await self._remove_exact_objects(prepared)
        await self._json_call(_ACK_STORAGE, parameters)
        # The Storage objects are gone and the organization is quiesced, so nothing can refetch
        # or re-cache its bundles: purge the geometry query caches before the backup gate.
        query_cache_purge = await self._purge_query_cache(command.organization_id)

        clearance = await self._backup_gate.clearance_reference(
            organization_id=command.organization_id,
            operation_id=command.operation_id,
        )
        if not clearance:
            raise BackupClearancePending(
                "Backup clearance is pending; the organization remains quiesced."
            )
        await self._void_call(
            _ACK_BACKUP,
            {**parameters, "clearance_reference": clearance},
        )
        finalized = await self._json_call(_FINALIZE, parameters)
        return {**finalized, "query_cache_purge": query_cache_purge}

    async def _purge_query_cache(self, organization_id: UUID) -> dict[str, Any]:
        try:
            result = await self._query_cache_purger.purge(organization_id=organization_id)
        except QueryCachePurgePending:
            raise
        except Exception:  # noqa: BLE001 - any failure is the resumable pending stop
            raise QueryCachePurgePending(
                "The geometry query service did not acknowledge the purge; "
                "the organization remains quiesced."
            ) from None
        if not isinstance(result, Mapping):
            raise QueryCachePurgePending("The geometry query service purge returned no acknowledgement.")
        return dict(result)

    async def _remove_exact_objects(self, inventory: Mapping[str, Any]) -> None:
        grouped: dict[str, set[str]] = defaultdict(set)
        objects = inventory.get("storage_objects", [])
        if not isinstance(objects, list):
            raise ValueError("Erasure inventory returned an invalid Storage manifest.")
        for item in objects:
            if not isinstance(item, Mapping):
                raise ValueError("Erasure inventory returned an invalid Storage item.")
            bucket = item.get("bucket")
            path = item.get("path")
            if not isinstance(bucket, str) or not bucket:
                raise ValueError("Erasure Storage item is missing its bucket.")
            if not isinstance(path, str) or not path:
                raise ValueError("Erasure Storage item is missing its exact path.")
            grouped[bucket].add(path)

        for bucket in sorted(grouped):
            paths = sorted(grouped[bucket])
            for offset in range(0, len(paths), self._storage_batch_size):
                await asyncio.to_thread(
                    self._storage.remove_from_bucket,
                    bucket,
                    paths[offset : offset + self._storage_batch_size],
                )

    async def _json_call(
        self, statement: Any, parameters: Mapping[str, str]
    ) -> dict[str, Any]:
        async with self._database.session() as session:
            async with session.begin():
                value = (await session.execute(statement, dict(parameters))).scalar_one()
        if not isinstance(value, Mapping):
            raise ValueError("Organization erasure returned an invalid result.")
        return dict(value)

    async def _void_call(
        self, statement: Any, parameters: Mapping[str, str]
    ) -> None:
        async with self._database.session() as session:
            async with session.begin():
                await session.execute(statement, dict(parameters))


def _database_config(url: str, settings: Any) -> RuntimeDatabaseConfig:
    return RuntimeDatabaseConfig(
        url=url,
        role="organization_eraser",
        pool_size=1,
        max_overflow=0,
        pool_timeout_seconds=settings.runtime_database_pool_timeout_seconds,
        statement_timeout_ms=max(settings.runtime_database_statement_timeout_ms, 120_000),
        lock_timeout_ms=settings.runtime_database_lock_timeout_ms,
        idle_transaction_timeout_ms=max(
            settings.runtime_database_idle_transaction_timeout_ms, 120_000
        ),
        drain_timeout_seconds=settings.runtime_database_drain_timeout_seconds,
        application_name="kyumi-organization-erasure",
    )


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Inventory or irreversibly erase one organization."
    )
    parser.add_argument("mode", choices=("inventory", "erase"))
    parser.add_argument("--organization-id", type=UUID, required=True)
    parser.add_argument("--operation-id", type=UUID)
    parser.add_argument("--fence-token", type=UUID)
    parser.add_argument(
        "--backup-clearance-reference",
        help="Opaque reference issued only after the provider backup lifecycle is clear.",
    )
    parser.add_argument(
        "--no-query-service",
        action="store_true",
        help="Only where the geometry query service was never deployed; recorded in the result.",
    )
    return parser


def _query_cache_purger(
    args: argparse.Namespace, environ: Mapping[str, str] | None = None
) -> QueryCachePurger:
    """The signed purge adapter from CAD_QUERY_SERVICE_URL and CAD_QUERY_HMAC_SECRET. Without
    them erasure stops at the purge step, unless --no-query-service was given."""
    environ = os.environ if environ is None else environ
    if getattr(args, "no_query_service", False):
        return SkippedQueryCachePurge()
    url = (environ.get("CAD_QUERY_SERVICE_URL") or "").strip()
    secret = environ.get("CAD_QUERY_HMAC_SECRET") or ""
    if not url or not secret:
        return UnconfiguredQueryCachePurge()
    from app.geometry_query.purge_client import QueryCachePurgeClient

    return QueryCachePurgeClient(url, secret)


async def _run_cli(args: argparse.Namespace) -> int:
    settings = get_settings()
    url = os.getenv("ORGANIZATION_ERASER_DATABASE_URL", "").strip()
    if not url:
        raise RuntimeError("ORGANIZATION_ERASER_DATABASE_URL is required.")

    database = RuntimeDatabase()
    await database.start(_database_config(url, settings))
    try:
        service = OrganizationErasureService(
            database,
            SupabaseStorageService(settings.supabase_url, settings.supabase_service_role_key),
            StaticBackupLifecycleGate(args.backup_clearance_reference),
            query_cache_purger=_query_cache_purger(args),
        )
        if args.mode == "inventory":
            result = await service.inventory(args.organization_id)
        else:
            if args.operation_id is None or args.fence_token is None:
                raise RuntimeError("erase requires --operation-id and --fence-token.")
            result = await service.erase(
                OrganizationErasureCommand(
                    organization_id=args.organization_id,
                    operation_id=args.operation_id,
                    fence_token=args.fence_token,
                )
            )
        print(json.dumps(result, sort_keys=True, default=str))
        return 0
    finally:
        await database.close()


def main() -> int:
    return asyncio.run(_run_cli(_parser().parse_args()))


if __name__ == "__main__":
    raise SystemExit(main())
