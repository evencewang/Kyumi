"""Waiting bundle reads (long-poll-cad-bundle-read, design Decisions 2-5).

The bundle read may hold a request until its file version's bundle row changes. This module is the API
process's registry of the reads it holds:

- at most `max_waiters` reads are held at once; the count is checked and taken with no `await` in between,
  so it is exact on the one event loop, and given back in a `finally`;
- the reads waiting on one file version share one checker: about every 0.5 s (with ±20 % jitter, from a
  random first offset) it reads the row once, under a current waiting read's principal (the read's own
  access: the runtime role's tenant-scoped SELECT), and hands it to each of them, so the database cost
  grows with the file versions watched, not with the tabs open;
- a tick is skipped while at most one connection of the runtime pool is free;
- a failed check ends every wait it served; a wait also ends at its deadline, and when the server notices
  that its client has gone.

Every waiting read has already passed the full authorized read of its file version, and its caller answers
with a fresh, fully authorized read: the row a checker reads is only a wake-up hint.
"""

from __future__ import annotations

import asyncio
import contextvars
import random
from collections.abc import Awaitable, Callable, Mapping
from contextlib import suppress
from dataclasses import dataclass, field
from time import monotonic
from typing import Any
from uuid import UUID

from sqlalchemy import text

from app.auth import InteractiveUserPrincipal
from app.core.runtime_database import RuntimeDatabase
from app.core.unit_of_work import principal_transaction

CHECK_SECONDS = 0.5
JITTER = 0.2
# The read-visible columns. A change in any of them wakes a waiting read even when `revision` did not move:
# the second trigger of design Decision 2, for a write that forgot to bump it.
VISIBLE_COLUMNS = ("status", "bundle_digest", "display_path", "thumbnail_path", "error_code")

WATCH_ROW = text(
    """
    select status, revision, bundle_digest, display_path, thumbnail_path, error_code
    from public.cad_bundles
    where file_version_id = cast(:file_version_id as uuid)
    """
)


def visible_state(row: Mapping[str, Any]) -> tuple[Any, ...]:
    """The row's read-visible columns, as a waiting read compares them."""
    return tuple(row.get(name) for name in VISIBLE_COLUMNS)


@dataclass(frozen=True)
class Held:
    """How one wait ended: `capped` (not held: the limit was reached), `changed`, `deadline`, `failed` (a
    check could not run; `error` says why) or `disconnected`; how long it was held, and how many checks
    ran or were skipped while it waited. `waiters` is the count held when a read was capped."""

    outcome: str
    waited_ms: int = 0
    checks: int = 0
    skipped_checks: int = 0
    error: BaseException | None = None
    waiters: int = 0


@dataclass(eq=False)
class _Waiter:
    principal: InteractiveUserPrincipal
    after: int
    visible: tuple[Any, ...]
    woken: asyncio.Event = field(default_factory=asyncio.Event)
    outcome: str | None = None
    error: BaseException | None = None
    checks: int = 0
    skipped: int = 0

    def changed_by(self, row: Mapping[str, Any] | None) -> bool:
        return row is None or row.get("revision") != self.after or visible_state(row) != self.visible

    def end(self, outcome: str, error: BaseException | None = None) -> None:
        if self.outcome is None:
            self.outcome, self.error = outcome, error
            self.woken.set()


@dataclass(eq=False)
class _Watch:
    """The reads waiting on one file version, in arrival order; the first one's principal checks."""

    waiters: list[_Waiter] = field(default_factory=list)


class CadBundleReadWaits:
    """The bundle reads this API process holds (design Decisions 3 and 4)."""

    def __init__(self, database: RuntimeDatabase, *, max_waiters: int, pool_capacity: int,
                 check_seconds: float = CHECK_SECONDS, jitter: float = JITTER,
                 rng: random.Random | None = None,
                 sleep: Callable[[float], Awaitable[Any]] = asyncio.sleep) -> None:
        self._database = database
        self._max_waiters = max(0, max_waiters)
        self._pool_capacity = pool_capacity
        self._check_seconds = check_seconds
        self._jitter = jitter
        self._random = rng or random.Random()
        self._sleep = sleep
        self._waiting = 0
        self._watches: dict[UUID, _Watch] = {}
        self._checkers: set[asyncio.Task[None]] = set()

    @property
    def max_waiters(self) -> int:
        return self._max_waiters

    @property
    def waiting(self) -> int:
        """The reads held now."""
        return self._waiting

    @property
    def watched(self) -> int:
        """The file versions with a checker now."""
        return len(self._watches)

    async def hold(self, principal: InteractiveUserPrincipal, file_version_id: UUID, *, after: int,
                   visible: tuple[Any, ...], seconds: float,
                   is_disconnected: Callable[[], Awaitable[bool]] | None = None) -> Held:
        """Hold one read until its file version's row has a `revision` other than `after` or read-visible
        columns other than `visible`, `seconds` pass, a check fails or its client is gone. A read beyond the
        limit is not held (`capped`)."""
        if self._waiting >= self._max_waiters:
            return Held("capped", waiters=self._waiting)
        self._waiting += 1  # taken with no await since the check (design Decision 4)
        started = monotonic()
        waiter = _Waiter(principal, after, visible)
        watch = self._watches.get(file_version_id)
        if watch is None:
            watch = self._watches[file_version_id] = _Watch()
            # Its own context: the checker outlives the request that started it.
            checker = asyncio.create_task(self._check(file_version_id, watch), name="cad-bundle-read-check",
                                          context=contextvars.Context())
            self._checkers.add(checker)
            checker.add_done_callback(self._checkers.discard)
        watch.waiters.append(waiter)
        try:
            deadline = started + seconds
            while waiter.outcome is None:
                remaining = deadline - monotonic()
                if remaining <= 0:
                    waiter.end("deadline")
                elif is_disconnected is not None and await is_disconnected():
                    waiter.end("disconnected")
                else:
                    with suppress(TimeoutError):
                        await asyncio.wait_for(waiter.woken.wait(), min(remaining, self._check_seconds))
        finally:
            self._waiting -= 1
            self._leave(file_version_id, watch, waiter)
        return Held(str(waiter.outcome), waited_ms=round((monotonic() - started) * 1000), checks=waiter.checks,
                    skipped_checks=waiter.skipped, error=waiter.error)

    async def _check(self, file_version_id: UUID, watch: _Watch) -> None:
        """One file version's checker: one row read per tick for every read waiting on it, until none is."""
        delay = self._random.uniform(0.0, self._check_seconds * (1 + self._jitter))
        while True:
            await self._sleep(delay)
            delay = self._check_seconds * self._random.uniform(1 - self._jitter, 1 + self._jitter)
            if not watch.waiters:
                return
            if self._pool_nearly_full():
                for waiter in watch.waiters:
                    waiter.skipped += 1
                continue
            # A read that joins while the row is read compares the next tick's row: this one may predate
            # its own read.
            served = list(watch.waiters)
            try:
                async with principal_transaction(self._database, served[0].principal) as session:
                    row = (await session.execute(WATCH_ROW, {"file_version_id": str(file_version_id)})
                           ).mappings().one_or_none()
            except Exception as error:  # noqa: BLE001 - a failed check ends the waits, never a 503
                for waiter in list(watch.waiters):
                    waiter.checks += 1
                    waiter.end("failed", error)
                    self._leave(file_version_id, watch, waiter)
                return
            for waiter in served:
                if waiter not in watch.waiters:
                    continue  # it left while the row was read
                waiter.checks += 1
                if waiter.changed_by(row):
                    waiter.end("changed")
                    self._leave(file_version_id, watch, waiter)

    def _pool_nearly_full(self) -> bool:
        """At most one connection of the runtime pool is free (design Decision 3)."""
        return self._database.snapshot().active_sessions >= self._pool_capacity - 1

    def _leave(self, file_version_id: UUID, watch: _Watch, waiter: _Waiter) -> None:
        """A read stops waiting; the last one to leave a file version retires its checker, which then ends
        at its next tick (it is never cancelled, so a check in flight finishes its transaction)."""
        if waiter in watch.waiters:
            watch.waiters.remove(waiter)
        if not watch.waiters and self._watches.get(file_version_id) is watch:
            del self._watches[file_version_id]
