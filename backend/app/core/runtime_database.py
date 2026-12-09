from __future__ import annotations

import asyncio
import re
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from enum import StrEnum
from typing import Any

from sqlalchemy import text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import (
    DBAPIError,
    OperationalError,
    TimeoutError as SQLAlchemyTimeoutError,
)
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from app.core.config import Settings


_ROLE_PATTERN = re.compile(r"^[a-z][a-z0-9_]{0,62}$")
_PROJECT_REF_PATTERN = re.compile(r"^[a-z0-9]{20}$")


def _login_matches_role(username: str | None, role: str) -> bool:
    if username == role:
        return True
    login_role, separator, project_ref = (username or "").partition(".")
    return (
        separator == "."
        and login_role == role
        and _PROJECT_REF_PATTERN.fullmatch(project_ref) is not None
    )


class RuntimeDatabaseErrorCode(StrEnum):
    NOT_CONFIGURED = "database_runtime_not_configured"
    DRAINING = "database_runtime_draining"
    INVALID_CONFIGURATION = "database_runtime_invalid_configuration"
    UNAVAILABLE = "database_runtime_unavailable"
    ACQUISITION_TIMEOUT = "database_runtime_acquisition_timeout"
    STATEMENT_TIMEOUT = "database_runtime_statement_timeout"
    LOCK_TIMEOUT = "database_runtime_lock_timeout"
    CONNECTION_INVALIDATED = "database_runtime_connection_invalidated"


class RuntimeDatabaseError(RuntimeError):
    """Credential-safe runtime database failure."""

    def __init__(self, code: RuntimeDatabaseErrorCode, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass(frozen=True)
class RuntimeDatabaseConfig:
    url: str
    role: str
    pool_size: int
    max_overflow: int
    pool_timeout_seconds: float
    statement_timeout_ms: int
    lock_timeout_ms: int
    idle_transaction_timeout_ms: int
    drain_timeout_seconds: float
    application_name: str

    @classmethod
    def from_settings(cls, settings: Settings) -> RuntimeDatabaseConfig:
        return cls(
            url=settings.runtime_database_url,
            role=settings.runtime_database_role,
            pool_size=settings.runtime_database_pool_size,
            max_overflow=settings.runtime_database_max_overflow,
            pool_timeout_seconds=settings.runtime_database_pool_timeout_seconds,
            statement_timeout_ms=settings.runtime_database_statement_timeout_ms,
            lock_timeout_ms=settings.runtime_database_lock_timeout_ms,
            idle_transaction_timeout_ms=settings.runtime_database_idle_transaction_timeout_ms,
            drain_timeout_seconds=settings.runtime_database_drain_timeout_seconds,
            application_name="kyumi-restapi-runtime",
        )


@dataclass(frozen=True)
class RuntimeDatabaseSnapshot:
    configured: bool
    ready: bool
    draining: bool
    active_sessions: int
    sessions_opened: int
    sessions_closed: int
    rejected_checkouts: int


def classify_runtime_database_error(error: BaseException) -> RuntimeDatabaseError:
    """Map driver details to a stable, credential-safe failure."""

    if isinstance(error, RuntimeDatabaseError):
        return error
    if isinstance(error, SQLAlchemyTimeoutError):
        return RuntimeDatabaseError(
            RuntimeDatabaseErrorCode.ACQUISITION_TIMEOUT,
            "The database connection pool is busy. Try again shortly.",
        )
    if isinstance(error, DBAPIError):
        sqlstate = getattr(error.orig, "sqlstate", None)
        if sqlstate == "57014":
            return RuntimeDatabaseError(
                RuntimeDatabaseErrorCode.STATEMENT_TIMEOUT,
                "The database statement exceeded its time budget.",
            )
        if sqlstate == "55P03":
            return RuntimeDatabaseError(
                RuntimeDatabaseErrorCode.LOCK_TIMEOUT,
                "The database lock could not be acquired in time.",
            )
        if error.connection_invalidated:
            return RuntimeDatabaseError(
                RuntimeDatabaseErrorCode.CONNECTION_INVALIDATED,
                "The database connection was interrupted.",
            )
    if isinstance(error, OperationalError):
        return RuntimeDatabaseError(
            RuntimeDatabaseErrorCode.UNAVAILABLE,
            "The runtime database is unavailable.",
        )
    return RuntimeDatabaseError(
        RuntimeDatabaseErrorCode.UNAVAILABLE,
        "The runtime database operation failed.",
    )


class RuntimeDatabase:
    """Owns one process engine and creates one mutable session per task/command."""

    def __init__(self) -> None:
        self._engine: AsyncEngine | None = None
        self._session_factory: async_sessionmaker[AsyncSession] | None = None
        self._config: RuntimeDatabaseConfig | None = None
        self._draining = False
        self._state_lock = asyncio.Lock()
        self._idle = asyncio.Event()
        self._idle.set()
        self._active_tasks: dict[asyncio.Task[Any], int] = {}
        self._active_sessions = 0
        self._sessions_opened = 0
        self._sessions_closed = 0
        self._rejected_checkouts = 0

    @property
    def enabled(self) -> bool:
        return self._engine is not None

    async def start(self, config: RuntimeDatabaseConfig) -> bool:
        if not config.url:
            return False

        async with self._state_lock:
            if self._engine is not None:
                return True
            self._validate_config(config)
            engine = create_async_engine(
                make_url(config.url),
                pool_size=config.pool_size,
                max_overflow=config.max_overflow,
                pool_timeout=config.pool_timeout_seconds,
                pool_pre_ping=True,
                pool_use_lifo=True,
                isolation_level="READ COMMITTED",
                connect_args={
                    "server_settings": {
                        "application_name": config.application_name,
                        "statement_timeout": str(config.statement_timeout_ms),
                        "lock_timeout": str(config.lock_timeout_ms),
                        "idle_in_transaction_session_timeout": str(
                            config.idle_transaction_timeout_ms
                        ),
                    }
                },
            )
            try:
                async with engine.connect() as connection:
                    row = (
                        await connection.execute(
                            text(
                                """
                                select
                                  session_user,
                                  current_user,
                                  role_row.rolsuper,
                                  role_row.rolbypassrls,
                                  exists (
                                    select 1
                                    from pg_catalog.pg_class as relation
                                    join pg_catalog.pg_namespace as namespace
                                      on namespace.oid = relation.relnamespace
                                    where relation.relowner = role_row.oid
                                      and namespace.nspname = 'public'
                                      and relation.relkind in ('r', 'p')
                                  ) as owns_public_table
                                from pg_catalog.pg_roles as role_row
                                where role_row.rolname = current_user
                                """
                            )
                        )
                    ).one()
                    if row[0] != config.role or row[1] != config.role:
                        raise RuntimeDatabaseError(
                            RuntimeDatabaseErrorCode.INVALID_CONFIGURATION,
                            "The runtime database credential does not connect directly as its declared role.",
                        )
                    if bool(row[2]) or bool(row[3]) or bool(row[4]):
                        raise RuntimeDatabaseError(
                            RuntimeDatabaseErrorCode.INVALID_CONFIGURATION,
                            "Runtime and worker database roles must be non-owner NOBYPASSRLS identities.",
                        )
            except asyncio.CancelledError:
                await engine.dispose()
                raise
            except BaseException as error:
                await engine.dispose()
                if isinstance(error, RuntimeDatabaseError):
                    raise
                raise classify_runtime_database_error(error) from error

            self._engine = engine
            self._session_factory = async_sessionmaker(
                engine,
                class_=AsyncSession,
                expire_on_commit=False,
                autoflush=False,
            )
            self._config = config
            self._draining = False
            return True

    async def close(self) -> None:
        async with self._state_lock:
            engine = self._engine
            config = self._config
            if engine is None:
                return
            self._draining = True
            active_tasks = tuple(self._active_tasks)

        if active_tasks and config is not None:
            try:
                await asyncio.wait_for(
                    self._idle.wait(), timeout=config.drain_timeout_seconds
                )
            except TimeoutError:
                current = asyncio.current_task()
                for task in active_tasks:
                    if task is not current and not task.done():
                        task.cancel()
                await asyncio.gather(
                    *(task for task in active_tasks if task is not current),
                    return_exceptions=True,
                )

        await engine.dispose()
        async with self._state_lock:
            self._engine = None
            self._session_factory = None
            self._config = None
            self._draining = False

    @asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        async with self._state_lock:
            factory = self._session_factory
            if factory is None:
                self._rejected_checkouts += 1
                raise RuntimeDatabaseError(
                    RuntimeDatabaseErrorCode.NOT_CONFIGURED,
                    "The runtime database foundation is not enabled.",
                )
            if self._draining:
                self._rejected_checkouts += 1
                raise RuntimeDatabaseError(
                    RuntimeDatabaseErrorCode.DRAINING,
                    "The runtime database is draining and cannot accept new work.",
                )
            task = asyncio.current_task()
            self._active_sessions += 1
            self._sessions_opened += 1
            self._idle.clear()
            if task is not None:
                self._active_tasks[task] = self._active_tasks.get(task, 0) + 1

        try:
            async with factory() as session:
                yield session
        finally:
            async with self._state_lock:
                self._active_sessions -= 1
                self._sessions_closed += 1
                if task is not None:
                    remaining = self._active_tasks.get(task, 1) - 1
                    if remaining > 0:
                        self._active_tasks[task] = remaining
                    else:
                        self._active_tasks.pop(task, None)
                if self._active_sessions == 0:
                    self._idle.set()

    def snapshot(self) -> RuntimeDatabaseSnapshot:
        return RuntimeDatabaseSnapshot(
            configured=bool(self._config and self._config.url),
            ready=self._engine is not None,
            draining=self._draining,
            active_sessions=self._active_sessions,
            sessions_opened=self._sessions_opened,
            sessions_closed=self._sessions_closed,
            rejected_checkouts=self._rejected_checkouts,
        )

    @staticmethod
    def _validate_config(config: RuntimeDatabaseConfig) -> None:
        if not _ROLE_PATTERN.fullmatch(config.role):
            raise RuntimeDatabaseError(
                RuntimeDatabaseErrorCode.INVALID_CONFIGURATION,
                "DATABASE_RUNTIME_ROLE is not a valid PostgreSQL role name.",
            )
        try:
            url = make_url(config.url)
        except Exception as error:
            raise RuntimeDatabaseError(
                RuntimeDatabaseErrorCode.INVALID_CONFIGURATION,
                "DATABASE_RUNTIME_URL is not a valid SQLAlchemy URL.",
            ) from error
        if url.drivername != "postgresql+asyncpg":
            raise RuntimeDatabaseError(
                RuntimeDatabaseErrorCode.INVALID_CONFIGURATION,
                "DATABASE_RUNTIME_URL must use the postgresql+asyncpg driver.",
            )
        if not _login_matches_role(url.username, config.role):
            raise RuntimeDatabaseError(
                RuntimeDatabaseErrorCode.INVALID_CONFIGURATION,
                "DATABASE_RUNTIME_URL must connect as DATABASE_RUNTIME_ROLE, "
                "directly or through a project-qualified pooler login.",
            )


_runtime_database = RuntimeDatabase()


async def init_runtime_database(settings: Settings) -> bool:
    return await _runtime_database.start(RuntimeDatabaseConfig.from_settings(settings))


async def close_runtime_database() -> None:
    await _runtime_database.close()


def get_runtime_database() -> RuntimeDatabase:
    return _runtime_database
