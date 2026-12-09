from __future__ import annotations

from app.core.config import Settings
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseConfig


_event_database = RuntimeDatabase()


def _dispatcher_config(settings: Settings) -> RuntimeDatabaseConfig:
    return RuntimeDatabaseConfig(
        url=settings.event_dispatcher_database_url,
        role="event_dispatcher",
        pool_size=2,
        max_overflow=0,
        pool_timeout_seconds=settings.runtime_database_pool_timeout_seconds,
        statement_timeout_ms=settings.runtime_database_statement_timeout_ms,
        lock_timeout_ms=settings.runtime_database_lock_timeout_ms,
        idle_transaction_timeout_ms=settings.runtime_database_idle_transaction_timeout_ms,
        drain_timeout_seconds=settings.runtime_database_drain_timeout_seconds,
        application_name="kyumi-restapi-event-dispatcher",
    )


async def init_event_database(settings: Settings) -> bool:
    return await _event_database.start(_dispatcher_config(settings))


async def close_event_database() -> None:
    await _event_database.close()


def get_event_database() -> RuntimeDatabase:
    return _event_database
