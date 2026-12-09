from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

from pydantic_core import to_jsonable_python
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.files import (
    Checkin,
    CheckinFile,
    FileVersion,
    Node,
    Part,
    PartMember,
    ProjectFile,
)
from app.operations.part_fileset import part_file_role_or_none
from app.repositories.command_receipts import store_receipt
from app.repositories.part_checkins import (
    PartRevisionSnapshotError,
    apply_part_number,
    next_revision_number,
)
from app.repositories.versions import VersionRepository


@dataclass(frozen=True, slots=True)
class ChangeCommandTarget:
    change_id: UUID
    part_id: UUID
    project_id: UUID


class PartReleaseRepositoryError(RuntimeError):
    def __init__(
        self,
        code: str,
        *,
        details: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(code)
        self.code = code
        self.details = details or {}


class PartReleaseRepository:
    def __init__(self, versions: VersionRepository) -> None:
        self._versions = versions

    @staticmethod
    async def change_target(
        session: AsyncSession,
        organization_id: UUID,
        change_id: UUID,
    ) -> ChangeCommandTarget | None:
        row = (
            await session.execute(
                select(Node.id, Part.id, Part.project_id)
                .join(
                    Part,
                    (Part.org_id == Node.org_id) & (Part.id == Node.part_id),
                )
                .where(
                    Node.org_id == organization_id,
                    Node.id == change_id,
                    Node.kind == "change",
                )
            )
        ).one_or_none()
        if row is None:
            return None
        return ChangeCommandTarget(
            change_id=row[0],
            part_id=row[1],
            project_id=row[2],
        )

    async def release_change(
        self,
        session: AsyncSession,
        *,
        organization_id: UUID,
        actor_user_id: UUID,
        target: ChangeCommandTarget,
        incorporates_node_id: UUID | None,
        operation_id: UUID,
        idempotency_key: str,
        request_hash: str,
    ) -> dict[str, Any]:
        replay = await self._versions._command_replay(
            session,
            actor_user_id=actor_user_id,
            command_kind="change.release",
            idempotency_key=idempotency_key,
            request_hash=request_hash,
        )
        if replay is not None:
            return replay

        part, change = await self._locked_part_and_change(
            session,
            organization_id=organization_id,
            target=target,
        )
        if change.path != "governed" or change.change_state not in {
            "checked_in",
            "in_review",
            "approved",
        }:
            raise PartReleaseRepositoryError(
                "change_not_releasable",
                details={"change_state": change.change_state, "path": change.path},
            )
        prior_release = await self._current_release(session, part)
        checkin = (
            await session.execute(
                select(Checkin)
                .where(
                    Checkin.org_id == part.org_id,
                    Checkin.node_id == change.id,
                )
                .order_by(Checkin.seq.desc())
                .limit(1)
            )
        ).scalar_one_or_none()
        if checkin is None:
            raise PartReleaseRepositoryError("revision_snapshot_required")

        incorporates = await self._incorporates_node(
            session,
            part=part,
            change=change,
            incorporates_node_id=incorporates_node_id,
        )
        now = datetime.now(UTC)

        await self._advance_official_files(session, part=part, checkin=checkin)
        try:
            part_number = await apply_part_number(
                session, part=part, checkin=checkin
            )
        except PartRevisionSnapshotError as error:
            # Part numbers are unique among a project's live parts, and a
            # proposed number can be claimed by another part before release.
            # Without this the snapshot helper's error escapes the release
            # path unmapped and the caller sees a 500 for a real conflict.
            if error.code != "part_number_conflict":
                raise
            raise PartReleaseRepositoryError(
                "part_number_conflict", details=error.details
            ) from error

        release = Node(
            id=uuid4(),
            org_id=part.org_id,
            part_id=part.id,
            kind="release",
            parent_id=prior_release.id,
            label=None,
            revision_number=await next_revision_number(session, part=part),
            # A leaf advances by promoting a revision snapshot; the governed path adds an
            # approval gate in front of it, not a different kind of release.
            release_reason="checkin",
            released_at=now,
            released_by=actor_user_id,
            promoted_checkin_id=checkin.id,
            incorporates_node_id=incorporates.id if incorporates is not None else None,
            created_by=actor_user_id,
            created_at=now,
            updated_at=now,
        )
        session.add(release)
        await session.flush()

        part.current_release_id = release.id
        part.updated_at = now
        change.change_state = "released"
        change.updated_at = now
        await session.flush()

        result = to_jsonable_python(
            {
                "part_id": part.id,
                "project_id": part.project_id,
                "change_id": change.id,
                "release_id": release.id,
                "parent_release_id": release.parent_id,
                "promoted_checkin_id": checkin.id,
                "incorporates_node_id": release.incorporates_node_id,
                "revision_number": release.revision_number,
                "part_number": part_number,
                "released_at": release.released_at,
                "change_state": change.change_state,
            }
        )
        await store_receipt(
            session,
            actor_user_id=actor_user_id,
            command_kind="change.release",
            idempotency_key=idempotency_key,
            organization_id=part.org_id,
            operation_id=operation_id,
            request_hash=request_hash,
            project_id=part.project_id,
            result=result,
        )
        return result

    @staticmethod
    async def _locked_part_and_change(
        session: AsyncSession,
        *,
        organization_id: UUID,
        target: ChangeCommandTarget,
    ) -> tuple[Part, Node]:
        part = (
            await session.execute(
                select(Part)
                .where(
                    Part.org_id == organization_id,
                    Part.id == target.part_id,
                    Part.project_id == target.project_id,
                )
                .with_for_update()
            )
        ).scalar_one_or_none()
        if part is None:
            raise PartReleaseRepositoryError("change_not_found")
        change = (
            await session.execute(
                select(Node)
                .where(
                    Node.org_id == part.org_id,
                    Node.part_id == part.id,
                    Node.id == target.change_id,
                    Node.kind == "change",
                )
                .with_for_update()
            )
        ).scalar_one_or_none()
        if change is None:
            raise PartReleaseRepositoryError("change_not_found")
        return part, change

    @staticmethod
    async def _current_release(session: AsyncSession, part: Part) -> Node:
        if part.current_release_id is None:
            raise PartReleaseRepositoryError("current_release_missing")
        release = (
            await session.execute(
                select(Node)
                .where(
                    Node.org_id == part.org_id,
                    Node.part_id == part.id,
                    Node.id == part.current_release_id,
                    Node.kind == "release",
                )
                .with_for_update()
            )
        ).scalar_one_or_none()
        if release is None:
            raise PartReleaseRepositoryError("current_release_invalid")
        return release

    @staticmethod
    async def _incorporates_node(
        session: AsyncSession,
        *,
        part: Part,
        change: Node,
        incorporates_node_id: UUID | None,
    ) -> Node | None:
        if incorporates_node_id is None:
            return None
        if incorporates_node_id == change.id:
            raise PartReleaseRepositoryError("incorporates_invalid")
        node = (
            await session.execute(
                select(Node).where(
                    Node.org_id == part.org_id,
                    Node.part_id == part.id,
                    Node.id == incorporates_node_id,
                )
            )
        ).scalar_one_or_none()
        if node is None:
            raise PartReleaseRepositoryError("incorporates_invalid")
        return node

    @staticmethod
    async def _advance_official_files(
        session: AsyncSession,
        *,
        part: Part,
        checkin: Checkin,
    ) -> None:
        rows = (
            await session.execute(
                select(ProjectFile, FileVersion, CheckinFile.role)
                .select_from(CheckinFile)
                .join(
                    FileVersion,
                    (FileVersion.org_id == CheckinFile.org_id)
                    & (FileVersion.id == CheckinFile.file_version_id),
                )
                .join(
                    ProjectFile,
                    (FileVersion.org_id == ProjectFile.org_id)
                    & (FileVersion.file_id == ProjectFile.id),
                )
                .where(
                    CheckinFile.org_id == part.org_id,
                    CheckinFile.checkin_id == checkin.id,
                    ProjectFile.project_id == part.project_id,
                )
                .order_by(ProjectFile.id)
                .with_for_update(of=ProjectFile)
            )
        ).all()
        if not rows:
            raise PartReleaseRepositoryError("fileset_incomplete")
        desired_file_ids = [project_file.id for project_file, _version, _role in rows]
        holders = list(
            (
                await session.execute(
                    select(PartMember, Part.deleted_at)
                    .join(
                        Part,
                        (Part.org_id == PartMember.org_id)
                        & (Part.id == PartMember.part_id),
                    )
                    .where(
                        PartMember.org_id == part.org_id,
                        PartMember.file_id.in_(desired_file_ids),
                    )
                    .order_by(PartMember.file_id, PartMember.part_id)
                    .with_for_update(of=PartMember)
                )
            ).all()
        )
        stale_holders = [
            member for member, deleted_at in holders if deleted_at is not None
        ]
        for member in stale_holders:
            await session.delete(member)
        live_holders = [
            member for member, deleted_at in holders if deleted_at is None
        ]
        if any(member.part_id != part.id for member in live_holders):
            raise PartReleaseRepositoryError("fileset_member_conflict")

        current_members = {
            member.file_id: member
            for member in (
                await session.execute(
                    select(PartMember)
                    .where(
                        PartMember.org_id == part.org_id,
                        PartMember.part_id == part.id,
                    )
                    .order_by(PartMember.file_id)
                    .with_for_update()
                )
            ).scalars()
        }
        await session.execute(
            delete(PartMember).where(
                PartMember.org_id == part.org_id,
                PartMember.part_id == part.id,
                PartMember.file_id.not_in(desired_file_ids),
            )
        )
        for project_file, version, role in rows:
            if role != part_file_role_or_none(project_file.file_type):
                raise PartReleaseRepositoryError("fileset_incomplete")
            membership = current_members.get(project_file.id)
            if membership is None:
                session.add(
                    PartMember(
                        org_id=part.org_id,
                        part_id=part.id,
                        file_id=project_file.id,
                        role=role,
                        added_by=checkin.checked_in_by,
                    )
                )
            else:
                membership.role = role
            project_file.current_version_id = version.id
        await session.flush()
