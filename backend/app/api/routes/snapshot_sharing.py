from __future__ import annotations

from functools import lru_cache
from typing import Annotated

from fastapi import APIRouter, Depends, Response

from app.api.dependencies import get_supabase_storage_service
from app.core.config import get_settings
from app.core.runtime_database import get_runtime_database
from app.schemas.snapshot_sharing import (
    PublicSnapshotCapabilityCommand,
    PublicSnapshotFileResourceCommand,
    PublicSnapshotProjection,
    PublicSnapshotResourceProjection,
)
from app.services.snapshot_sharing import RepositorySnapshotSharingService
from app.api.routes.share_links import get_share_link_service, optional_share_identity
from app.services.share_access import ShareIdentity


router = APIRouter()


@lru_cache(maxsize=1)
def get_snapshot_sharing_service() -> RepositorySnapshotSharingService:
    return get_share_link_service()


def _public_response_headers(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"
    response.headers["Referrer-Policy"] = "no-referrer"


@router.post(
    "/public/snapshot-shares/resolve",
    response_model=PublicSnapshotProjection,
)
async def resolve_public_snapshot(
    command: PublicSnapshotCapabilityCommand,
    response: Response,
    service: Annotated[
        RepositorySnapshotSharingService, Depends(get_snapshot_sharing_service)
    ],
    identity: ShareIdentity = Depends(optional_share_identity),
) -> PublicSnapshotProjection:
    _public_response_headers(response)
    return await service.resolve(command.capability, identity=identity, visitor_token=command.visitor_token)


@router.post(
    "/public/snapshot-shares/resource",
    response_model=PublicSnapshotResourceProjection,
)
async def resolve_public_snapshot_resource(
    command: PublicSnapshotFileResourceCommand,
    response: Response,
    service: Annotated[
        RepositorySnapshotSharingService, Depends(get_snapshot_sharing_service)
    ],
    identity: ShareIdentity = Depends(optional_share_identity),
) -> PublicSnapshotResourceProjection:
    _public_response_headers(response)
    return await service.resource(
        command.capability,
        file_version_id=command.file_version_id,
        resource_kind=command.resource_kind,
        identity=identity,
        visitor_token=command.visitor_token,
        page_number=command.page_number,
    )
