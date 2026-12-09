from __future__ import annotations

from app.core.config import Settings
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseConfig


_processing_database = RuntimeDatabase()


def _worker_config(settings: Settings) -> RuntimeDatabaseConfig:
    return RuntimeDatabaseConfig(
        url=settings.processing_worker_database_url,
        role="processing_worker",
        pool_size=settings.processing_concurrency_limit + 1,
        max_overflow=0,
        pool_timeout_seconds=settings.runtime_database_pool_timeout_seconds,
        statement_timeout_ms=settings.runtime_database_statement_timeout_ms,
        lock_timeout_ms=settings.runtime_database_lock_timeout_ms,
        idle_transaction_timeout_ms=settings.runtime_database_idle_transaction_timeout_ms,
        drain_timeout_seconds=settings.processing_worker_drain_seconds,
        application_name="kyumi-restapi-processing-worker",
    )


async def init_processing_database(settings: Settings) -> bool:
    return await _processing_database.start(_worker_config(settings))


async def close_processing_database() -> None:
    await _processing_database.close()


def get_processing_database() -> RuntimeDatabase:
    return _processing_database
