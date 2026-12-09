from __future__ import annotations

from app.core.config import Settings
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseConfig


# The CAD bundle worker's own engine. It reuses the assembly_worker role and its DSN
# (ASSEMBLY_WORKER_DATABASE_URL, DECISIONS D11) but not the model-structure engine, so it
# starts with CAD_BUNDLE_ENABLED whether or not ASSEMBLY_VIEW_ENABLED is set.
_cad_bundle_database = RuntimeDatabase()


def _worker_config(settings: Settings) -> RuntimeDatabaseConfig:
    return RuntimeDatabaseConfig(
        url=settings.assembly_worker_database_url,
        role="assembly_worker",
        # One connection per concurrent build, one per thumbnail writing after ready (as many as builds;
        # move-cad-bundle-tail-off-critical-path, design Decision 5) and one for the claim loop.
        pool_size=2 * settings.cad_bundle_concurrency_limit + 1,
        max_overflow=0,
        pool_timeout_seconds=settings.runtime_database_pool_timeout_seconds,
        statement_timeout_ms=settings.runtime_database_statement_timeout_ms,
        lock_timeout_ms=settings.runtime_database_lock_timeout_ms,
        idle_transaction_timeout_ms=settings.runtime_database_idle_transaction_timeout_ms,
        drain_timeout_seconds=settings.assembly_worker_drain_seconds,
        application_name="kyumi-restapi-cad-bundle-worker",
    )


async def init_cad_bundle_database(settings: Settings) -> bool:
    return await _cad_bundle_database.start(_worker_config(settings))


async def close_cad_bundle_database() -> None:
    await _cad_bundle_database.close()


def get_cad_bundle_database() -> RuntimeDatabase:
    return _cad_bundle_database
