from __future__ import annotations

from app.core.config import Settings
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseConfig

# The notification worker's own login (OpenSpec change email-notifications). The role has no
# table grants: it runs only the private lease functions of 20261014120000_email_notifications.

_notification_database = RuntimeDatabase()


def _worker_config(settings: Settings) -> RuntimeDatabaseConfig:
    return RuntimeDatabaseConfig(
        url=settings.notification_worker_database_url,
        role="notification_worker",
        pool_size=2,
        max_overflow=0,
        pool_timeout_seconds=settings.runtime_database_pool_timeout_seconds,
        statement_timeout_ms=settings.runtime_database_statement_timeout_ms,
        lock_timeout_ms=settings.runtime_database_lock_timeout_ms,
        idle_transaction_timeout_ms=settings.runtime_database_idle_transaction_timeout_ms,
        drain_timeout_seconds=10,
        application_name="kyumi-restapi-notification-worker",
    )


async def init_notification_database(settings: Settings) -> bool:
    return await _notification_database.start(_worker_config(settings))


async def close_notification_database() -> None:
    await _notification_database.close()


def get_notification_database() -> RuntimeDatabase:
    return _notification_database
