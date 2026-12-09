"""Bounded, explicitly invoked operator port. No daemon, provider deletion, or public endpoint.

Runtime supplies ExactStorageClearance after separately approved process/gateway/raw-byte proof.
The application never infers authority closure from HTTP success or metadata absence.
"""

from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal, Protocol
from uuid import UUID, uuid4

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker


class StorageClearancePending(RuntimeError):
    pass


@dataclass(frozen=True)
class StorageClearanceRequest:
    database_name: str
    key_id: UUID
    organization_id: UUID
    bucket: str
    object_key: str
    clearance_class: Literal["ordinary", "org_erasure"]
    operation_id: UUID | None
    fence_token: UUID | None
    attempts_json: str
    generations_json: str
    manifest_sha256: str

    @property
    def attempt_ids(self) -> list[UUID]:
        return [UUID(item["id"]) for item in json.loads(self.attempts_json)]


@dataclass(frozen=True)
class StorageClearanceProof:
    request: StorageClearanceRequest
    closed_at: datetime
    absence_at: datetime
    api_producers_exited: bool
    provider_writers_exited: bool
    gateway_generation_retired: bool
    capabilities_closed: bool
    raw_versions_absent: bool
    metadata_absent: bool
    operator_evidence: dict[str, Any]


class ExactStorageClearance(Protocol):
    async def verify(self, request: StorageClearanceRequest) -> StorageClearanceProof:
        """Runtime verifies exact scope, terminates authority and reconciles all physical versions."""
        ...


class IssueUploadOperatorDatabase:
    """Explicit Runtime-owned admin engine, separate from non-owner RuntimeDatabase.

    This module does not construct engines, read privileged credentials or launch a process.
    Runtime injects its approved engine; every operation verifies the real session role.
    """

    def __init__(self, engine: AsyncEngine):
        self._sessions = async_sessionmaker(engine, expire_on_commit=False)

    def session(self) -> AsyncSession:
        return self._sessions()


class IssueUploadCleanupService:
    def __init__(
        self,
        database: IssueUploadOperatorDatabase,
        *,
        clearance: ExactStorageClearance | None = None,
    ):
        self._database = database
        self._clearance = clearance

    @staticmethod
    async def _operator(session):
        role = (await session.execute(text("select session_user"))).scalar_one()
        if role != "postgres":
            raise PermissionError("Existing operational admin session required.")

    async def expire(self, *, limit: int = 100) -> int:
        if not 1 <= limit <= 100:
            raise ValueError("Expiry pass is limited to 100 stages.")
        async with self._database.session() as session, session.begin():
            await self._operator(session)
            ids = (
                (
                    await session.execute(
                        text("""
                select id from public.issue_upload_stages where state='open' and expires_at<=clock_timestamp()
                order by expires_at,id for update skip locked limit :limit
            """),
                        {"limit": limit},
                    )
                )
                .scalars()
                .all()
            )
            for stage_id in ids:
                await session.execute(
                    text(
                        "update public.issue_upload_stages set state='expired' where id=:id"
                    ),
                    {"id": stage_id},
                )
            return len(ids)

    async def _request(
        self, session, key_id, *, operation_id=None, fence_token=None, lock=False
    ):
        await self._operator(session)
        row = (
            (
                await session.execute(
                    text(
                        "select * from private.issue_upload_cleanup_keys where id=:id"
                        + (" for update" if lock else "")
                    ),
                    {"id": key_id},
                )
            )
            .mappings()
            .one()
        )
        if operation_id is None:
            eligible = (
                await session.execute(
                    text("""
                select (not k.adopted and k.terminal_reason is not null or k.adopted and exists(
                  select 1 from public.thread_attachment_deletions d
                  join public.issue_upload_stage_files f on f.org_id=k.org_id and f.id=k.file_id
                  join public.issue_upload_stages s on s.org_id=f.org_id and s.id=f.stage_id
                  where d.org_id=k.org_id and d.storage_path=k.object_key
                    and d.project_id=k.project_id and d.thread_id=s.thread_id
                    and d.attachment_id=f.attachment_id and f.state='adopted'
                    and f.verified_key=k.object_key))
                  and not exists(select 1 from public.thread_attachments a where a.org_id=k.org_id and a.storage_path=k.object_key)
                from private.issue_upload_cleanup_keys k where k.id=:id
            """),
                    {"id": key_id},
                )
            ).scalar_one()
        else:
            eligible = (
                await session.execute(
                    text("""
                select exists(select 1 from private.issue_upload_erasure_manifest m
                 join private.organization_erasure_operations o on o.organization_id=m.org_id
                  and o.operation_id=m.operation_id and o.fence_token=m.fence_token
                 where m.key_id=:id and m.operation_id=:operation and m.fence_token=:fence and o.phase='storage_pending')
            """),
                    {"id": key_id, "operation": operation_id, "fence": fence_token},
                )
            ).scalar_one()
        if not eligible:
            raise StorageClearancePending(
                "The exact key is not authorized for this cleanup class."
            )
        attempts = (
            await session.execute(
                text("""
            select coalesce(jsonb_agg(to_jsonb(a) order by a.id),'[]'::jsonb)
            from private.issue_upload_authority_attempts a where a.key_id=:id
        """),
                {"id": key_id},
            )
        ).scalar_one()
        generations = (
            await session.execute(
                text("""
            select coalesce(jsonb_agg(to_jsonb(g) order by g.id),'[]'::jsonb)
            from private.issue_upload_provider_generations g where g.id=(select allocation_generation_id from private.issue_upload_cleanup_keys where id=:id) or g.id in(
              select generation_id from private.issue_upload_authority_attempts where key_id=:id)
        """),
                {"id": key_id},
            )
        ).scalar_one()
        self._require_verified_generations(generations)
        if any(g["state"] != "sealed" for g in generations):
            raise StorageClearancePending(
                "Every provider generation must be sealed before clearance verification."
            )
        database_name = (
            await session.execute(text("select current_database()"))
        ).scalar_one()
        immutable_key = {
            k: v
            for k, v in row.items()
            if k not in ("next_attempt_at", "lease_token", "lease_until")
        }
        manifest = {
            "database_name": database_name,
            "key": immutable_key,
            "attempts": attempts,
            "generations": generations,
            "operation_id": operation_id,
            "fence_token": fence_token,
        }
        digest = hashlib.sha256(
            json.dumps(
                manifest, sort_keys=True, default=str, separators=(",", ":")
            ).encode()
        ).hexdigest()
        return StorageClearanceRequest(
            database_name,
            key_id,
            row["org_id"],
            row["bucket"],
            row["object_key"],
            "ordinary" if operation_id is None else "org_erasure",
            operation_id,
            fence_token,
            json.dumps(attempts, sort_keys=True),
            json.dumps(generations, sort_keys=True),
            digest,
        )

    @staticmethod
    def _require_verified_generations(generations: Any) -> None:
        # A managed endpoint binds uploads, but cannot prove physical writer
        # retirement or the absence of every stored object version.
        if not isinstance(generations, list) or not generations:
            raise StorageClearancePending("Physical storage identity is unverified.")
        for generation in generations:
            if (
                not isinstance(generation, dict)
                or generation.get("provider_kind") != "self_hosted"
                or generation.get("identity_evidence") != "physical_verified"
                or not isinstance(generation.get("provider_identity"), str)
                or not generation["provider_identity"].strip()
                or not isinstance(generation.get("volume_identity"), str)
                or not generation["volume_identity"].strip()
                or not isinstance(generation.get("image_digest"), str)
                or not re.fullmatch(r"sha256:[0-9a-f]{64}", generation["image_digest"])
            ):
                raise StorageClearancePending("Physical storage identity is unverified.")

    @staticmethod
    def _validate_proof(
        request: StorageClearanceRequest, proof: StorageClearanceProof
    ) -> None:
        try:
            generations = json.loads(request.generations_json)
        except (TypeError, ValueError) as error:
            raise StorageClearancePending("Physical storage identity is unverified.") from error
        IssueUploadCleanupService._require_verified_generations(generations)
        if (
            proof.request != request
            or proof.closed_at.tzinfo is None
            or proof.absence_at.tzinfo is None
            or proof.absence_at <= proof.closed_at
        ):
            raise StorageClearancePending(
                "Clearance proof does not match its immutable request."
            )
        if not all(
            value is True
            for value in (
                proof.api_producers_exited,
                proof.provider_writers_exited,
                proof.gateway_generation_retired,
                proof.capabilities_closed,
                proof.raw_versions_absent,
                proof.metadata_absent,
            )
        ):
            raise StorageClearancePending(
                "Authority and physical absence are not both proved."
            )
        if (
            not proof.operator_evidence
            or len(json.dumps(proof.operator_evidence)) > 32768
        ):
            raise StorageClearancePending("Bounded provider evidence is required.")

    @staticmethod
    async def _complete_ordinary_deletion(session, request):
        if request.clearance_class != "ordinary":
            return
        # Org-erasure clearance has a different fence and may retain live references.
        # It must never act as an ordinary deletion acknowledgement.
        kind = (
            await session.execute(
                text(
                    "select clearance_class from private.issue_upload_clearances where key_id=:id"
                ),
                {"id": request.key_id},
            )
        ).scalar_one()
        if kind != "ordinary":
            raise StorageClearancePending("This key has a different clearance class.")
        await session.execute(
            text("""
            update public.thread_attachment_deletions d set completed_at=clock_timestamp()
            from private.issue_upload_cleanup_keys k
            join public.issue_upload_stage_files f on f.org_id=k.org_id and f.id=k.file_id
            join public.issue_upload_stages s on s.org_id=f.org_id and s.id=f.stage_id
            where k.id=:id and k.adopted and k.bucket='thread-attachments'
              and f.state='adopted' and f.verified_key=k.object_key
              and d.org_id=k.org_id and d.project_id=k.project_id
              and d.thread_id=s.thread_id and d.attachment_id=f.attachment_id
              and d.storage_path=k.object_key and d.completed_at is null
              and not exists(select 1 from public.thread_attachments a
                where a.org_id=k.org_id and a.storage_path=k.object_key)
        """),
            {"id": request.key_id},
        )

    async def _clear_key_claimed(
        self,
        key_id: UUID,
        *,
        claim_token: UUID,
        operation_id: UUID | None = None,
        fence_token: UUID | None = None,
    ) -> None:
        if self._clearance is None:
            raise StorageClearancePending(
                "A verified Runtime storage-clearance adapter is required."
            )
        if (operation_id is None) != (fence_token is None):
            raise ValueError("Erasure operation and fence must be supplied together.")
        async with self._database.session() as session, session.begin():
            request = await self._request(
                session,
                key_id,
                operation_id=operation_id,
                fence_token=fence_token,
                lock=True,
            )
            existing = (
                await session.execute(
                    text(
                        "select id from private.issue_upload_clearances where key_id=:id"
                    ),
                    {"id": key_id},
                )
            ).scalar_one_or_none()
            if existing:
                await self._complete_ordinary_deletion(session, request)
                return
        proof = await self._clearance.verify(request)
        self._validate_proof(request, proof)
        async with self._database.session() as session, session.begin():
            owned = (
                await session.execute(
                    text("""select id from private.issue_upload_cleanup_keys
                where id=:id and lease_token=:token and lease_until>clock_timestamp() for update"""),
                    {"id": key_id, "token": claim_token},
                )
            ).scalar_one_or_none()
            if owned is None:
                raise StorageClearancePending(
                    "The operator claim expired during verification."
                )
            current = await self._request(
                session,
                key_id,
                operation_id=operation_id,
                fence_token=fence_token,
                lock=True,
            )
            if current != request:
                raise StorageClearancePending(
                    "The authority manifest changed during verification."
                )
            existing = (
                await session.execute(
                    text(
                        "select id from private.issue_upload_clearances where key_id=:id"
                    ),
                    {"id": key_id},
                )
            ).scalar_one_or_none()
            if existing:
                await self._complete_ordinary_deletion(session, request)
                return
            evidence = {
                "database_name": request.database_name,
                "bucket": request.bucket,
                "object_key": request.object_key,
                "generations": json.loads(request.generations_json),
                "operator": proof.operator_evidence,
                **{
                    name: getattr(proof, name)
                    for name in (
                        "api_producers_exited",
                        "provider_writers_exited",
                        "gateway_generation_retired",
                        "capabilities_closed",
                        "raw_versions_absent",
                        "metadata_absent",
                    )
                },
            }
            await session.execute(
                text("""insert into private.issue_upload_clearances
                (id,org_id,key_id,attempt_ids,clearance_class,operation_id,fence_token,closed_at,absence_at,manifest_sha256,evidence)
                values(:id,:org,:key,:attempts,:kind,:operation,:fence,:closed,:absent,:hash,cast(:evidence as jsonb))"""),
                {
                    "id": uuid4(),
                    "org": request.organization_id,
                    "key": key_id,
                    "attempts": request.attempt_ids,
                    "kind": request.clearance_class,
                    "operation": operation_id,
                    "fence": fence_token,
                    "closed": proof.closed_at,
                    "absent": proof.absence_at,
                    "hash": request.manifest_sha256,
                    "evidence": json.dumps(evidence),
                },
            )

            await self._complete_ordinary_deletion(session, request)

    async def clear_key(
        self,
        key_id: UUID,
        *,
        operation_id: UUID | None = None,
        fence_token: UUID | None = None,
    ) -> None:
        if self._clearance is None:
            raise StorageClearancePending(
                "A verified Runtime storage-clearance adapter is required."
            )
        token = uuid4()
        async with self._database.session() as session, session.begin():
            await self._operator(session)
            claimed = (
                await session.execute(
                    text("""update private.issue_upload_cleanup_keys
                set lease_token=:token,lease_until=clock_timestamp()+interval '30 minutes'
                where id=:id and (lease_until is null or lease_until<clock_timestamp()) returning id"""),
                    {"id": key_id, "token": token},
                )
            ).scalar_one_or_none()
            if claimed is None:
                raise StorageClearancePending("This key has an active operator claim.")
        try:
            await self._clear_key_claimed(
                key_id,
                claim_token=token,
                operation_id=operation_id,
                fence_token=fence_token,
            )
        finally:
            async with self._database.session() as session, session.begin():
                await self._operator(session)
                await session.execute(
                    text("""update private.issue_upload_cleanup_keys set
                    lease_token=null,lease_until=null,next_attempt_at=clock_timestamp()+interval '5 minutes'
                    where id=:id and lease_token=:token"""),
                    {"id": key_id, "token": token},
                )

    async def clear_erasure(
        self, organization_id: UUID, operation_id: UUID, fence_token: UUID
    ) -> None:
        if self._clearance is None:
            raise StorageClearancePending(
                "A verified Runtime storage-clearance adapter is required."
            )
        async with self._database.session() as session, session.begin():
            await self._operator(session)
            ids = (
                (
                    await session.execute(
                        text("""select key_id from private.issue_upload_erasure_manifest
                where org_id=:org and operation_id=:operation and fence_token=:fence order by key_id"""),
                        {
                            "org": organization_id,
                            "operation": operation_id,
                            "fence": fence_token,
                        },
                    )
                )
                .scalars()
                .all()
            )
        # Erasure is explicit/exact-scoped; ordinary scheduled passes retain their 100-key cap.
        for key_id in ids:
            await self.clear_key(
                key_id, operation_id=operation_id, fence_token=fence_token
            )

    async def clear(self, *, limit: int = 100) -> int:
        if not 1 <= limit <= 100:
            raise ValueError("Cleanup pass is limited to 100 keys.")
        if self._clearance is None:
            raise StorageClearancePending(
                "A verified Runtime storage-clearance adapter is required."
            )
        async with self._database.session() as session, session.begin():
            await self._operator(session)
            ids = (
                (
                    await session.execute(
                        text("""select k.id from private.issue_upload_cleanup_keys k
                where k.next_attempt_at<=clock_timestamp() and (k.lease_until is null or k.lease_until<clock_timestamp())
                  and (not exists(select 1 from private.issue_upload_clearances c where c.key_id=k.id)
                    or exists(select 1 from private.issue_upload_clearances c
                      join public.issue_upload_stage_files f on f.org_id=k.org_id and f.id=k.file_id
                      join public.issue_upload_stages s on s.org_id=f.org_id and s.id=f.stage_id
                      join public.thread_attachment_deletions d on d.org_id=k.org_id
                        and d.project_id=k.project_id and d.thread_id=s.thread_id
                        and d.attachment_id=f.attachment_id and d.storage_path=k.object_key
                      where c.key_id=k.id and c.clearance_class='ordinary'
                        and k.adopted and f.state='adopted' and f.verified_key=k.object_key
                        and d.completed_at is null))
                  and ((not k.adopted and k.terminal_reason is not null) or (k.adopted and exists(
                    select 1 from public.thread_attachment_deletions d
                  join public.issue_upload_stage_files f on f.org_id=k.org_id and f.id=k.file_id
                  join public.issue_upload_stages s on s.org_id=f.org_id and s.id=f.stage_id
                  where d.org_id=k.org_id and d.storage_path=k.object_key
                    and d.project_id=k.project_id and d.thread_id=s.thread_id
                    and d.attachment_id=f.attachment_id and f.state='adopted'
                    and f.verified_key=k.object_key)))
                  and not exists(select 1 from public.thread_attachments a where a.org_id=k.org_id and a.storage_path=k.object_key)
                order by k.next_attempt_at,k.id limit :limit"""),
                        {"limit": limit},
                    )
                )
                .scalars()
                .all()
            )
        cleared = 0
        for key_id in ids:
            try:
                await self.clear_key(key_id)
            except StorageClearancePending:
                continue
            cleared += 1
        return cleared
