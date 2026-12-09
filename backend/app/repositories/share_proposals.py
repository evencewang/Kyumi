"""Tenant-scoped proposal persistence. Service layer enforces author/member policy."""
from __future__ import annotations

from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.share_proposals import ShareProposal, ShareProposalUpload
from app.schemas.share_proposals import ShareProposalProjection


class ShareProposalRepository:
    async def get(self, session: AsyncSession, org_id: UUID, proposal_id: UUID, *, lock: bool = False) -> ShareProposal | None:
        statement = select(ShareProposal).where(ShareProposal.org_id == org_id, ShareProposal.id == proposal_id)
        if lock:
            statement = statement.with_for_update().execution_options(populate_existing=True)
        return (await session.execute(statement)).scalar_one_or_none()

    async def list(self, session: AsyncSession, org_id: UUID, *, share_link_id: UUID | None = None, part_id: UUID | None = None, author_user_id: UUID | None = None) -> list[ShareProposal]:
        statement = select(ShareProposal).where(ShareProposal.org_id == org_id)
        if share_link_id is not None:
            statement = statement.where(ShareProposal.share_link_id == share_link_id)
        if part_id is not None:
            statement = statement.where(ShareProposal.part_id == part_id)
        if author_user_id is not None:
            statement = statement.where(ShareProposal.author_user_id == author_user_id)
        return list((await session.execute(statement.order_by(ShareProposal.created_at.desc()).limit(200))).scalars())

    async def uploads(self, session: AsyncSession, proposal: ShareProposal) -> list[ShareProposalUpload]:
        return list((await session.execute(select(ShareProposalUpload).where(
            ShareProposalUpload.org_id == proposal.org_id,
            ShareProposalUpload.proposal_id == proposal.id,
        ).order_by(ShareProposalUpload.created_at, ShareProposalUpload.id))).scalars())

    async def upload(self, session: AsyncSession, proposal: ShareProposal, upload_id: UUID) -> ShareProposalUpload | None:
        return (await session.execute(select(ShareProposalUpload).where(
            ShareProposalUpload.org_id == proposal.org_id,
            ShareProposalUpload.proposal_id == proposal.id,
            ShareProposalUpload.id == upload_id,
        ).with_for_update())).scalar_one_or_none()

    async def projection(self, session: AsyncSession, proposal: ShareProposal) -> ShareProposalProjection:
        return ShareProposalProjection(
            id=proposal.id, share_link_id=proposal.share_link_id,
            part_id=proposal.part_id, author_user_id=proposal.author_user_id,
            state=proposal.state, name=proposal.changes.get("name"),
            description=proposal.changes.get("description"), changed_fields=sorted(proposal.changes),
            created_at=proposal.created_at, updated_at=proposal.updated_at,
            applied_draft_id=proposal.applied_draft_id,
            files=[dict(upload_id=row.id, slot=row.slot,
                        replace_file_version_id=row.replace_file_version_id,
                        file_name=row.file_name, file_type=row.file_type,
                        size_bytes=row.size_bytes, state=row.state)
                   for row in await self.uploads(session, proposal)],
        )
