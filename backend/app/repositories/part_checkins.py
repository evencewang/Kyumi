from __future__ import annotations

from typing import Any

from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.files import Checkin, Node, Part


class PartRevisionSnapshotError(RuntimeError):
    """Revision-snapshot validation error shared with Release promotion."""

    def __init__(
        self,
        code: str,
        *,
        details: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(code)
        self.code = code
        self.details = details or {}


async def next_revision_number(session: AsyncSession, *, part: Part) -> int:
    """Revision N+1 for a Part. Numbers count per Part from the one it was
    born at, 1 unless its creator named another (R334), and never skip."""
    highest = (
        await session.execute(
            select(func.coalesce(func.max(Node.revision_number), 0)).where(
                Node.org_id == part.org_id,
                Node.part_id == part.id,
                Node.kind == "release",
            )
        )
    ).scalar_one()
    return int(highest) + 1


async def assert_part_number_available(
    session: AsyncSession, *, part: Part, part_number: str
) -> None:
    """Fail legibly before the database's project-unique index.

    A part number is unique among the project's live parts; a removed part's
    number is free again (R200, R207, R248).
    """
    conflict = (
        await session.execute(
            select(Part.id).where(
                Part.org_id == part.org_id,
                Part.project_id == part.project_id,
                Part.id != part.id,
                Part.deleted_at.is_(None),
                func.lower(func.btrim(Part.part_number))
                == part_number.strip().lower(),
            )
        )
    ).scalar_one_or_none()
    if conflict is not None:
        raise PartRevisionSnapshotError(
            "part_number_conflict", details={"part_number": part_number}
        )


async def claim_part_number(
    session: AsyncSession, *, part: Part, part_number: str
) -> str:
    """Serialize and check one part number within the part's project.

    Every writer of a part number takes the same lock key, so two parts of one
    project cannot take one number at once (R200, R207).
    """
    normalized = part_number.strip()
    await session.execute(
        text("select pg_advisory_xact_lock(hashtextextended(:key, 0))"),
        {"key": f"part-number:{part.org_id}:{part.project_id}:{normalized.lower()}"},
    )
    await assert_part_number_available(session, part=part, part_number=normalized)
    return normalized


async def apply_part_number(
    session: AsyncSession, *, part: Part, checkin: Checkin
) -> str | None:
    """Promote a revision snapshot's proposed Part number at Release."""
    proposed = checkin.proposed_part_number
    if proposed is None:
        return part.part_number
    normalized = await claim_part_number(session, part=part, part_number=proposed)
    part.part_number = normalized
    return normalized
