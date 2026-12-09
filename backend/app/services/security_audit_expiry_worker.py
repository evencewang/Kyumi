"""Bounded reconciliation of natural link expiry, using the existing event worker login."""
from __future__ import annotations

import asyncio
from uuid import uuid4

from sqlalchemy import text

from app.core.observability import OperationalLogger
from app.services.security_audit_expiry import append_due_share_expiry


logger = OperationalLogger(__name__)
_COLUMNS = "id,org_id,project_id,expires_at,revoked_at,revision,role,audience,recipient_grants,access_mode,allow_download"
_CANDIDATES = text("""
    select link.id,link.org_id from public.node_snapshot_share_links link
    cross join private.security_audit_config config
    where config.singleton and config.coverage_started_at is not null
      and link.expires_at >= config.coverage_started_at and link.expires_at <= clock_timestamp()
      and link.revoked_at is null
      and not exists (select 1 from public.org_security_audit_events event
        where event.org_id=link.org_id and event.resource_id=link.id
          and event.event_type='share_link_expired' and event.occurred_at=link.expires_at)
    order by link.expires_at,link.id limit :limit
""")


class SecurityAuditExpiryWorker:
    def __init__(self, database, *, batch_size: int = 50, interval_seconds: float = 30):
        self._database = database
        self._batch_size = min(max(batch_size, 1), 100)
        self._interval = interval_seconds
        self._worker_id = f"security-audit-expiry:{uuid4()}"
        self._task = None

    def start(self):
        if self._database.enabled and self._task is None:
            self._task = asyncio.create_task(self._run(), name="security-audit-expiry")

    async def stop(self):
        if self._task is not None:
            self._task.cancel()
            await asyncio.gather(self._task, return_exceptions=True)
            self._task = None

    async def run_once(self) -> int:
        async with self._database.session() as session:
            async with session.begin():
                candidates = (await session.execute(_CANDIDATES, {"limit": self._batch_size})).mappings().all()
        appended = 0
        for candidate in candidates:
            async with self._database.session() as session:
                async with session.begin():
                    await session.execute(text("""select
                        set_config('app.principal_kind','event_dispatcher',true),
                        set_config('app.worker_kind','event_dispatcher',true),
                        set_config('app.worker_id',:worker,true),
                        set_config('app.worker_org_id',:org,true),
                        set_config('app.worker_job_id',:job,true)"""),
                        {"worker": self._worker_id, "org": str(candidate["org_id"]), "job": str(candidate["id"])})
                    await session.execute(text("select pg_advisory_xact_lock(hashtextextended(:key,0))"),
                                          {"key": f"security-audit-share:{candidate['id']}"})
                    link = (await session.execute(text(f"select {_COLUMNS} from public.node_snapshot_share_links where id=cast(:id as uuid) and org_id=cast(:org as uuid)"),
                                                   {"id": str(candidate["id"]), "org": str(candidate["org_id"])})).mappings().one_or_none()
                    if link is not None and await append_due_share_expiry(session, link) is not None:
                        appended += 1
        return appended

    async def _run(self):
        while True:
            try:
                await self.run_once()
            except asyncio.CancelledError:
                raise
            except Exception:
                # Database details can include bound values; never include them in operational logs.
                logger.warning("Security audit expiry reconciliation failed.", event="security_audit.expiry_failed")
            await asyncio.sleep(self._interval)
