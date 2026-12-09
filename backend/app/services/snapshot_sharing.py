from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any, Mapping
from uuid import UUID

from sqlalchemy.exc import DBAPIError

from app.api.contracts import VersionedApiError
from app.core.public_snapshot_context import (
    PublicSnapshotContextError,
    public_snapshot_transaction,
)
from app.core.observability import OperationalLogger
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.repositories.snapshot_sharing import (
    SnapshotShareRepositoryError,
    SnapshotSharingRepository,
)
from app.schemas.snapshot_sharing import (
    PublicSnapshotProjection,
    PublicSnapshotResourceProjection,
)
from app.services.snapshot_share_tokens import (
    SnapshotShareTokenCodec,
    SnapshotShareTokenError,
)
from app.services.supabase_storage import SupabaseStorageService


logger = OperationalLogger(__name__)


_UNAVAILABLE = "This shared revision is unavailable."
_SIGNED_RESOURCE_SECONDS = 300


class RepositorySnapshotSharingService:
    def __init__(
        self,
        database: RuntimeDatabase,
        storage: SupabaseStorageService,
        *,
        secret: str,
        repository: SnapshotSharingRepository | None = None,
    ) -> None:
        self._database = database
        self._storage = storage
        self._codec = SnapshotShareTokenCodec(secret)
        self._repository = repository or SnapshotSharingRepository()

    async def resolve(self, capability: str) -> PublicSnapshotProjection:
        token = self._decode(capability)
        try:
            async with public_snapshot_transaction(
                self._database, token.organization_id, token.link_id
            ) as session:
                row = await self._repository.public_link(
                    session,
                    organization_id=token.organization_id,
                    link_id=token.link_id,
                    generation=token.generation,
                )
                if row is None:
                    raise VersionedApiError(404, "SNAPSHOT_SHARE_UNAVAILABLE", _UNAVAILABLE)
                projection, _resource_manifest = (
                    await self._repository.build_snapshot_payload(session, row)
                )
                projection["expires_at"] = row["expires_at"]
                return PublicSnapshotProjection.model_validate(projection)
        except VersionedApiError:
            raise
        except SnapshotShareRepositoryError as error:
            raise VersionedApiError(
                404, "SNAPSHOT_SHARE_UNAVAILABLE", _UNAVAILABLE
            ) from error
        except PublicSnapshotContextError as error:
            raise VersionedApiError(
                404, "SNAPSHOT_SHARE_UNAVAILABLE", _UNAVAILABLE
            ) from error
        except (RuntimeDatabaseError, DBAPIError) as error:
            raise VersionedApiError(503, "SNAPSHOT_SHARE_UNAVAILABLE", _UNAVAILABLE) from error

    async def resource(
        self,
        capability: str,
        *,
        file_version_id: UUID,
        resource_kind: str,
    ) -> PublicSnapshotResourceProjection:
        token = self._decode(capability)
        try:
            async with public_snapshot_transaction(
                self._database, token.organization_id, token.link_id
            ) as session:
                row = await self._repository.public_link(
                    session,
                    organization_id=token.organization_id,
                    link_id=token.link_id,
                    generation=token.generation,
                )
                if row is None:
                    raise VersionedApiError(404, "SNAPSHOT_SHARE_UNAVAILABLE", _UNAVAILABLE)
                _projection, resource_manifest = (
                    await self._repository.build_snapshot_payload(session, row)
                )
        except VersionedApiError:
            raise
        except SnapshotShareRepositoryError as error:
            raise VersionedApiError(
                404, "SNAPSHOT_SHARE_UNAVAILABLE", _UNAVAILABLE
            ) from error
        except PublicSnapshotContextError as error:
            raise VersionedApiError(
                404, "SNAPSHOT_SHARE_UNAVAILABLE", _UNAVAILABLE
            ) from error
        except (RuntimeDatabaseError, DBAPIError) as error:
            raise VersionedApiError(
                503, "SNAPSHOT_SHARE_UNAVAILABLE", _UNAVAILABLE
            ) from error
        file_entry = next(
            (
                item
                for item in resource_manifest.get("files", [])
                if item.get("file_version_id") == str(file_version_id)
            ),
            None,
        )
        if not isinstance(file_entry, dict):
            raise VersionedApiError(404, "SNAPSHOT_SHARE_UNAVAILABLE", _UNAVAILABLE)
        selected: Mapping[str, Any] | None
        if resource_kind == "source":
            selected = file_entry.get("source")
            mime_type = str(file_entry.get("mime_type") or "application/octet-stream")
        else:
            selected = next(
                (
                    artifact
                    for artifact in file_entry.get("artifacts", [])
                    if artifact.get("kind") == resource_kind
                ),
                None,
            )
            artifact_format = str(selected.get("format")) if isinstance(selected, dict) else ""
            mime_type = {
                "glb": "model/gltf-binary",
                "png": "image/png",
            }.get(artifact_format, "application/octet-stream")
        if not isinstance(selected, dict):
            raise VersionedApiError(404, "SNAPSHOT_SHARE_UNAVAILABLE", _UNAVAILABLE)
        url = self._storage.create_signed_url(
            str(selected["bucket"]),
            str(selected["storage_path"]),
            _SIGNED_RESOURCE_SECONDS,
            # The one grant that hands out the bytes as they were uploaded:
            # a guest downloads them, never renders them in the page (R336;
            # the code review, finding 2.10). The worker's own artifacts
            # below (a GLB, a thumbnail) are drawn, so they stay inline.
            **({"download": True} if resource_kind == "source" else {}),
        )
        return PublicSnapshotResourceProjection(
            file_version_id=file_version_id,
            resource_kind=resource_kind,
            url=url,
            expires_at=datetime.now(UTC) + timedelta(seconds=_SIGNED_RESOURCE_SECONDS),
            mime_type=mime_type,
        )

    def _decode(self, capability: str):
        try:
            return self._codec.decode(capability)
        except SnapshotShareTokenError as error:
            raise VersionedApiError(404, "SNAPSHOT_SHARE_UNAVAILABLE", _UNAVAILABLE) from error
