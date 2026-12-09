"""Wire contract for the additive project/part catalog read model.

The legacy full-array `GET /v1/projects` response is frozen; these DTOs serve
only the new paged sibling endpoints. A page is an offset bookmark bound to
the caller's query shape — the binding covers actor, active organization,
and every ordering/filter input, and a stale or tampered cursor restarts at
page one instead of erroring. The binding is never an authority: it encodes
no permission, and rows are always re-derived from the caller's current
authorization scope.
"""

from __future__ import annotations

import base64
import hashlib
import json
from enum import IntEnum
from typing import Literal, Annotated
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

from app.schemas.parts import PartSummaryProjection
from app.schemas.product_structure import ProductStructureProjection
from app.schemas.versions import FileProjection


ProjectCatalogSort = Literal["name", "status", "last_activity", "assembly_revision", "updated", "created"]
PartCatalogSort = Literal["name", "project_name", "part_revision", "status", "updated"]
class CatalogUpdatedWindow(IntEnum):
    week = 7
    month = 30


CatalogDirection = Literal["asc", "desc"]
ProjectCatalogStatus = Literal["active", "archived"]
PartCatalogStatus = Literal["placed", "unplaced"]


class _CatalogModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ProjectCatalogItem(_CatalogModel):
    id: UUID
    name: str | None = None
    description: str | None = None
    # `creating` rows read "Importing" in the live list (R286, R292).
    status: Literal["creating", "active", "archived"]
    created_at: str
    updated_at: str
    last_activity_at: str | None = None
    content_updated_at: str | None = None
    part_count: int | None = None
    file_count: int = 0
    open_threads: int = 0
    active_review_count: int = 0
    root_part_id: UUID | None = None
    root_current_release_id: UUID | None = None
    assembly_revision_number: int | None = None
    current_user_role_key: str | None = None
    current_user_permissions: list[str] = Field(default_factory=list)
    project_number: str | None = None
    # Saved content still converting (`processing`) or whose conversion
    # failed; null when ready or never processed. It never gates the row.
    processing_state: Literal["processing", "failed"] | None = None


class ProjectCatalogPage(_CatalogModel):
    items: list[ProjectCatalogItem] = Field(default_factory=list)
    total_count: int = 0
    next_cursor: str | None = None
    # One bounded step back under the same binding (null on the first page);
    # `offset` is this page's actual offset after any restart — together
    # they make Previous, reload, and the truthful row range explicit
    # without any client-side cursor decoding or history.
    previous_cursor: str | None = None
    offset: int = 0
    restarted: bool = False


class PartCatalogItem(_CatalogModel):
    project_id: UUID
    project_name: str | None = None
    part_id: UUID
    name: str
    kind: Literal["part", "assembly"] = "part"
    part_number: str | None = None
    current_release_id: UUID | None = None
    part_revision_number: int | None = None
    content_updated_at: str | None = None
    status: Literal["placed", "unplaced"]
    out_of_lens: bool = False
    current_user_role_key: str | None = None
    current_user_permissions: list[str] = Field(default_factory=list)
    processing_state: Literal["processing", "failed"] | None = None


class PartCatalogPage(_CatalogModel):
    items: list[PartCatalogItem] = Field(default_factory=list)
    total_count: int = 0
    next_cursor: str | None = None
    previous_cursor: str | None = None
    offset: int = 0
    restarted: bool = False


def catalog_cursor_binding(
    *,
    user_id: UUID,
    org_id: UUID,
    scope: str,
    q: str | None,
    status: str | None,
    sort: str,
    direction: str,
    project_lens: UUID | None = None,
    group_id: UUID | None = None,
    ungrouped: bool = False,
    group_ids: list[UUID] | None = None,
    updated_within_days: int | None = None,
    kinds: list[str] | None = None,
    project_status: str | None = None,
    project_ids: list[UUID] | None = None,
) -> str:
    """Fingerprint of every input a page depends on besides the offset.

    Two cursors decode against each other only when the whole view shape
    (who, where, what filter, which order) matches, so a bookmark from a
    different sort or a different user restarts rather than resumes.
    """

    payload = json.dumps(
        {
            "user_id": str(user_id),
            "org_id": str(org_id),
            "scope": scope,
            "q": q,
            "status": status,
            "sort": sort,
            "direction": direction,
            "project_lens": str(project_lens) if project_lens is not None else None,
            "group_id": str(group_id) if group_id is not None else None,
            "ungrouped": ungrouped,
            "group_ids": sorted(str(id_) for id_ in set(group_ids or [])),
            "updated_within_days": updated_within_days,
            "kinds": sorted(set(kinds or [])),
            "project_status": project_status,
            "project_ids": sorted(str(id_) for id_ in set(project_ids or [])),
        },
        sort_keys=True,
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()[:16]


def encode_catalog_cursor(offset: int, binding: str) -> str:
    raw = json.dumps({"o": offset, "b": binding}, sort_keys=True).encode("utf-8")
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def decode_catalog_cursor(token: str | None, binding: str) -> tuple[int, bool]:
    """Return `(offset, restarted)` for a cursor under the given binding.

    An absent cursor is a normal first page — offset 0, not a restart.
    Invalid base64/JSON, a foreign binding, or a negative offset restart the
    listing at page one. This is weak consistency by design: no snapshot or
    epoch table chases concurrent changes.
    """

    if not token:
        return 0, False
    try:
        padded = token + "=" * (-len(token) % 4)
        data = json.loads(base64.urlsafe_b64decode(padded.encode("ascii")))
        offset = int(data["o"])  # type: ignore[index]
        cursor_binding = str(data["b"])  # type: ignore[index]
    except (ValueError, KeyError, TypeError):
        return 0, True
    if cursor_binding != binding or offset < 0:
        return 0, True
    return offset, False


class CatalogGroupFacet(_CatalogModel):
    id: UUID
    count: int


class CatalogKindFacets(_CatalogModel):
    part: int = 0
    subassembly: int = 0


class CatalogProjectFacet(_CatalogModel):
    id: UUID
    name: str | None
    count: int


class ProjectCatalogFacets(_CatalogModel):
    can_create_part: bool = False
    projects: list[CatalogProjectFacet] = Field(default_factory=list)
    groups: list[CatalogGroupFacet] = Field(default_factory=list)
    kinds: CatalogKindFacets = Field(default_factory=CatalogKindFacets)


class ProjectCatalogDetailsCommand(_CatalogModel):
    project_ids: list[UUID] = Field(min_length=1, max_length=18)


class ProjectCatalogDetail(_CatalogModel):
    structure: ProductStructureProjection
    parts: list[PartSummaryProjection]
    files: list[FileProjection]
    content_updated_at: str | None = None
    part_content_updated_at: dict[str, str | None] = Field(default_factory=dict)
    processing_state: Literal["processing", "failed"] | None = None
    part_processing_state: dict[str, Literal["processing", "failed"]] = Field(default_factory=dict)


class ProjectCatalogDetailSuccess(_CatalogModel):
    project_id: UUID
    status: Literal["ok"] = "ok"
    detail: ProjectCatalogDetail


class ProjectCatalogDetailFailure(_CatalogModel):
    # Only echo the supplied ID. Never return cached names or hidden counts.
    project_id: UUID
    status: Literal["unavailable"] = "unavailable"
    error_code: str


class ProjectCatalogDetailsPage(_CatalogModel):
    items: list[Annotated[ProjectCatalogDetailSuccess | ProjectCatalogDetailFailure, Field(discriminator="status")]]


class CatalogSearchItem(_CatalogModel):
    kind: Literal["project", "part", "file"]
    key: str
    project: ProjectCatalogItem
    part: PartCatalogItem | None = None
    file: FileProjection | None = None
    usage_path: list[str] = Field(default_factory=list)
    parent_path: list[str] = Field(default_factory=list)
    parent_part_id: UUID | None = None


class CatalogSearchPage(_CatalogModel):
    items: list[CatalogSearchItem] = Field(default_factory=list)
    total_count: int
    offset: int
    page: int
