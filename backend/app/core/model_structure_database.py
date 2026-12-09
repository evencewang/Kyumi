from __future__ import annotations

from app.core.config import Settings
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseConfig


_model_structure_database = RuntimeDatabase()


def _worker_config(settings: Settings) -> RuntimeDatabaseConfig:
    return RuntimeDatabaseConfig(
        url=settings.assembly_worker_database_url,
        role="assembly_worker",
        pool_size=settings.assembly_concurrency_limit,
        max_overflow=0,
        pool_timeout_seconds=settings.runtime_database_pool_timeout_seconds,
        statement_timeout_ms=settings.runtime_database_statement_timeout_ms,
        lock_timeout_ms=settings.runtime_database_lock_timeout_ms,
        idle_transaction_timeout_ms=settings.runtime_database_idle_transaction_timeout_ms,
        drain_timeout_seconds=settings.assembly_worker_drain_seconds,
        application_name="kyumi-restapi-assembly-worker",
    )


async def init_model_structure_database(settings: Settings) -> bool:
    return await _model_structure_database.start(_worker_config(settings))


async def close_model_structure_database() -> None:
    await _model_structure_database.close()


def get_model_structure_database() -> RuntimeDatabase:
    return _model_structure_database
