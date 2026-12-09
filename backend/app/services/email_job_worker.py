"""Claim a durable delivery before sending; uncertain acceptance is never retried."""
from __future__ import annotations

import asyncio
from uuid import uuid4

from sqlalchemy import text

from app.core.observability import OperationalLogger
from app.schemas.email_jobs import EmailJobContent, PrepareEmailJob

logger = OperationalLogger(__name__)
ELIGIBILITY_TIMEOUT_SECONDS = 30
PRE_SEND_CHECK_TIMEOUT_SECONDS = 10
FINISH_MARGIN_SECONDS = 20


class EmailJobWorker:
    def __init__(self, database, service, *, poll_seconds=5, lease_seconds=120, batch_size=10):
        self.database, self.service = database, service
        self.poll_seconds, self.lease_seconds, self.batch_size = poll_seconds, lease_seconds, batch_size
        delivery_timeout = getattr(service.settings, "toldem_timeout_seconds", 15)
        if lease_seconds < ELIGIBILITY_TIMEOUT_SECONDS + PRE_SEND_CHECK_TIMEOUT_SECONDS + delivery_timeout + FINISH_MARGIN_SECONDS:
            raise ValueError("Email job lease must cover eligibility, delivery deadline, and completion margin")
        self.task = None

    def start(self):
        if self.task is None:
            self.task = asyncio.create_task(self._loop(), name="toldem-email-job-worker")

    async def stop(self):
        if self.task:
            self.task.cancel()
            await asyncio.gather(self.task, return_exceptions=True)
            self.task = None

    async def _loop(self):
        while True:
            try:
                handled = await self.run_once()
            except asyncio.CancelledError:
                raise
            except Exception as error:  # noqa: BLE001 - isolate a durable worker round
                logger.error("Email job worker round failed.", event="email_job.round_failed", error=error)
                handled = 0
            if not handled:
                await asyncio.sleep(self.poll_seconds)

    async def run_once(self):
        handled = 0
        # Claim one at a time; a slow transport cannot let a prefetched batch's
        # leases expire before the worker even starts their SMTP requests.
        for _ in range(self.batch_size):
            lease = uuid4()
            async with self.database.session() as session, session.begin():
                await session.execute(text("""update private.email_job_deliveries set status='unknown',retryable=false,
                    last_error_code='worker_lease_expired',lease_id=null,lease_expires_at=null,updated_at=now()
                    where status='sending' and lease_expires_at < now()"""))
                row = (await session.execute(text("""select d.id,d.email,d.user_id,d.job_id,j.content
                    from private.email_job_deliveries d join private.email_jobs j on j.id=d.job_id
                    where d.status='queued' and j.cancelled_at is null order by d.updated_at,d.id
                    for update of d skip locked limit 1"""))).mappings().one_or_none()
                if row is None:
                    break
                row = dict(row)
                await session.execute(text("""update private.email_job_deliveries set status='sending',attempts=attempts+1,
                    lease_id=cast(:lease as uuid),lease_expires_at=now()+(:seconds * interval '1 second'),updated_at=now()
                    where id=cast(:id as uuid)"""), {"id": str(row["id"]), "lease": str(lease), "seconds": self.lease_seconds})
            await self._send(row, lease)
            handled += 1
        return handled

    async def _send(self, row, lease):
        command = PrepareEmailJob.model_validate(row["content"])
        try:
            async with asyncio.timeout(ELIGIBILITY_TIMEOUT_SECONDS):
                eligible, excluded = await self.service.revalidate_recipient(command, row["email"], row["user_id"])
        except Exception:  # noqa: BLE001 - no transport started, eligibility failure is safe to retry
            await self._finish(row["id"], lease, "failed", "eligibility_unavailable", retryable=True)
            return
        # Account-backed snapshot deliveries must not become external addresses
        # after account deletion or email change. Never silently retarget an email.
        if eligible and row["user_id"] is not None and eligible[0]["user_id"] != str(row["user_id"]):
            eligible, excluded = [], {"account_changed": 1}
        if not eligible:
            await self._finish(row["id"], lease, "dropped", next(iter(excluded), "not_eligible"))
            return
        try:
            async with asyncio.timeout(PRE_SEND_CHECK_TIMEOUT_SECONDS):
                async with self.database.session() as session, session.begin():
                    latest = (await session.execute(text("""select d.status,d.lease_id,d.lease_expires_at>now() as valid,j.cancelled_at,
                        exists(select 1 from private.email_address_suppressions s where s.email=d.email and s.topic in (:topic,'*')) as suppressed
                        from private.email_job_deliveries d join private.email_jobs j on j.id=d.job_id
                        where d.id=cast(:id as uuid)"""), {"id": str(row["id"]), "topic": command.topic})).one()
        except Exception:  # noqa: BLE001 - no delivery started; a bounded pre-send check can be retried
            await self._finish(row["id"], lease, "failed", "eligibility_unavailable", retryable=True)
            return
        if latest.status != "sending" or latest.lease_id != lease or not latest.valid:
            return
        if latest.cancelled_at or latest.suppressed:
            await self._finish(row["id"], lease, "cancelled" if latest.cancelled_at else "dropped", "cancelled" if latest.cancelled_at else "suppressed")
            return
        from app.services.toldem_transport import (
            ToldemDeliveryUnknownError,
            ToldemRejectedError,
            ToldemTemporaryError,
        )
        try:
            message_id = await self.service.deliver(EmailJobContent.model_validate({key: command.model_dump()[key] for key in EmailJobContent.model_fields}), row["email"], delivery_id=row["id"])
        except ToldemTemporaryError as error:
            await self._finish(row["id"], lease, "failed", error.code, retryable=True)
        except ToldemRejectedError as error:
            await self._finish(row["id"], lease, "failed", error.code)
        except ToldemDeliveryUnknownError as error:
            await self._finish(row["id"], lease, "unknown", error.code)
        except asyncio.CancelledError:
            # Keep the durable sending marker; lease recovery becomes unknown.
            raise
        except Exception:  # noqa: BLE001 - uncertain send must never be retried
            await self._finish(row["id"], lease, "unknown", "transport_unknown")
        else:
            await self._finish(row["id"], lease, "accepted", None, message_id=message_id)

    async def _finish(self, identifier, lease, status, code, *, retryable=False, message_id=None):
        async with self.database.session() as session, session.begin():
            await session.execute(text("""update private.email_job_deliveries set status=:status,last_error_code=:code,
                retryable=:retryable,provider_message_id=:message,lease_id=null,lease_expires_at=null,updated_at=now()
                where id=cast(:id as uuid) and lease_id=cast(:lease as uuid) and status='sending'"""), {
                    "id": str(identifier), "lease": str(lease), "status": status, "code": code,
                    "retryable": retryable, "message": message_id})
