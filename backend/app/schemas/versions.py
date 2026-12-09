from __future__ import annotations

from datetime import datetime
from typing import Any, Literal, TypeAlias
from uuid import UUID

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    RootModel,
    field_validator,
)


FileType: TypeAlias = Literal["pdf", "image", "cad", "other"]
PartChangePath: TypeAlias = Literal["fast", "governed"]
PartMemberRole: TypeAlias = Literal["drawing", "model"]
VersionNodeType: TypeAlias = Literal["revision", "branch", "iteration"]
VersionNodeStatus: TypeAlias = Literal[
    "in_work",
    "in_review",
    "released",
    "merged",
    "abandoned",
    "obsolete",
    "deleted",
]


class _CommandModel(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class _ProjectionModel(BaseModel):
    # Runtime functions return table rows. Preserve additive columns during the
    # rollback window instead of silently stripping them at the HTTP boundary.
    model_config = ConfigDict(extra="allow")


class FileVersionProjection(_ProjectionModel):
    id: UUID
    file_id: UUID
    version_number: int = Field(ge=1)
    storage_path: str
    file_size_bytes: int = Field(ge=0)
    mime_type: str
    content_hash: str | None = Field(pattern=r"^[0-9a-f]{64}$")
    uploaded_by: UUID | None = None
    change_summary: str | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)
    cad_metadata_form: dict[str, Any] = Field(default_factory=dict)
    viewer_prefs: dict[str, Any] | None = None
    created_at: datetime


class FileProjection(_ProjectionModel):
    id: UUID
    project_id: UUID
    name: str
    file_type: FileType
    current_version_id: UUID | None = None
    created_by: UUID | None = None
    created_at: datetime
    updated_at: datetime
    deleted_at: datetime | None = None
    deleted_by: UUID | None = None
    versions: list[FileVersionProjection] = Field(default_factory=list)


class FilePage(RootModel[list[FileProjection]]):
    pass


class FileVersionPage(RootModel[list[FileVersionProjection]]):
    pass


class FileVersionDownloadTarget(_ProjectionModel):
    file_version_id: UUID
    file_name: str
    storage_path: str


class FileVersionDownloadProjection(_ProjectionModel):
    file_version_id: UUID
    file_name: str
    signed_download_url: str
    expires_at: datetime


class RenameChangeCommand(_CommandModel):
    label: str = Field(min_length=1, max_length=160)

    @field_validator("label")
    @classmethod
    def normalize_label(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("A Change title cannot be blank.")
        return normalized


class RenameChangeProjection(_ProjectionModel):
    part_id: UUID
    change_id: UUID
    label: str


class VersionDisplayEntry(_ProjectionModel):
    file_version_id: UUID
    node_id: UUID
    label: str
    node_type: VersionNodeType
    node_status: VersionNodeStatus


class VersionDisplayProjection(RootModel[list[VersionDisplayEntry]]):
    pass


class ViewerPreferences(_ProjectionModel):
    viewer_prefs: dict[str, Any] | None = None


class SaveViewerPreferencesCommand(_CommandModel):
    viewer_prefs: dict[str, Any]
