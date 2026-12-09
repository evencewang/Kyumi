from __future__ import annotations

from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.schemas.parts import MAX_STARTING_REVISION, RelatedFileClassification
from app.schemas.guest_scope import GuestScopeRoot, GuestNodePermission



class _Command(BaseModel):
    model_config = ConfigDict(extra="forbid")


class _Projection(BaseModel):
    model_config = ConfigDict(extra="allow")


class InitialProjectFile(_Command):
    """A file the wizard uploaded through the caller's project draft: the
    STEP model (`initial_file`) or the drawing (`drawing_file`)."""

    draft_id: UUID
    draft_file_id: UUID


class InitialRelatedProjectFile(_Command):
    """A related file the wizard uploaded through the caller's project draft,
    with its kind (R336), any type (batch 03, 03h)."""

    draft_id: UUID
    draft_file_id: UUID
    classification: RelatedFileClassification = "others"


class CreateProjectCommand(_Command):
    name: str = Field(min_length=1, max_length=255)
    project_number: str | None = Field(default=None, max_length=255)
    description: str | None = None
    # The master's own name (R138, R265); the wizard prefills it with the
    # project name, and a blank one takes the project name.
    assembly_name: str | None = Field(default=None, max_length=255)
    # The STEP model, which imports; null with no drawing either is Add
    # later: the master is born empty at its first revision (R66, R137).
    initial_file: InitialProjectFile | None = None
    # The master's first revision number (R334, as New part; batch 03, 03h).
    starting_revision: int = Field(default=1, ge=1, le=MAX_STARTING_REVISION)
    # A PDF, PNG or JPG: lands on the first revision beside the model, in the
    # same check-in (batch 03, 03h).
    drawing_file: InitialProjectFile | None = None
    # Related files on that check-in; they need a model or a drawing beside
    # them (a check-in holds at least one file).
    related_files: list[InitialRelatedProjectFile] = Field(
        default_factory=list, max_length=200
    )

    @model_validator(mode="after")
    def draft_files_named_once(self) -> CreateProjectCommand:
        named = [
            item.draft_file_id
            for item in (self.initial_file, self.drawing_file, *self.related_files)
            if item is not None
        ]
        if len(set(named)) != len(named):
            raise ValueError("A draft file is named once.")
        return self

    @field_validator("project_number")
    @classmethod
    def normalize_number(cls, value: str | None) -> str | None:
        return value.strip() or None if value is not None else None

    @field_validator("assembly_name")
    @classmethod
    def normalize_assembly_name(cls, value: str | None) -> str | None:
        return value.strip() or None if value is not None else None

    @field_validator("name")
    @classmethod
    def normalize_name(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("Project name is required.")
        return normalized


def create_command_payload(command: CreateProjectCommand) -> dict[str, object]:
    """The create command as a fingerprint reads it: the keys added in batch
    03 (03h) are left out at their defaults, so a body sent before them
    hashes as it did and its receipt replays (`intent.py`'s precedent)."""

    payload = command.model_dump(mode="json")
    if payload.get("starting_revision") == 1:
        payload.pop("starting_revision", None)
    if payload.get("drawing_file") is None:
        payload.pop("drawing_file", None)
    if not payload.get("related_files"):
        payload.pop("related_files", None)
    return payload


class ProjectImportCommand(_Command):
    """Replace file (a new STEP) or Add later (null) on a project still importing."""

    initial_file: InitialProjectFile | None


class UpdateProjectCommand(_Command):
    name: str | None = Field(default=None, min_length=1, max_length=255)
    project_number: str | None = Field(default=None, max_length=255)
    description: str | None = None

    @field_validator("project_number")
    @classmethod
    def normalize_number(cls, value: str | None) -> str | None:
        return value.strip() or None if value is not None else None

    @model_validator(mode="after")
    def require_properties(self) -> UpdateProjectCommand:
        if not self.model_fields_set or ("name" in self.model_fields_set and self.name is None):
            raise ValueError("Supply project properties and a nonempty name when changing it.")
        return self

    @field_validator("name")
    @classmethod
    def normalize_name(cls, value: str | None) -> str:
        if value is None:
            raise ValueError("Project name is required.")
        normalized = value.strip()
        if not normalized:
            raise ValueError("Project name is required.")
        return normalized


class DuplicateProjectNumber(BaseModel):
    id: UUID
    name: str | None


class ProjectProjection(_Projection):
    id: UUID
    name: str | None = None
    org_id: UUID
    updated_at: str
    project_number: str | None = None
    description: str | None = None
    # `creating` while an uploaded assembly imports; every list shows it as
    # "Importing" (R286, R292). The three are always sent.
    status: Literal["creating", "active", "archived"]
    root_part_id: UUID | None
    # Derived from the import's processing, set only while `creating`.
    import_state: Literal["importing", "failed"] | None
    current_user_permissions: list[str] = Field(default_factory=list)
    current_user_role_key: str | None = None
    duplicate_project_numbers: list[DuplicateProjectNumber] = Field(default_factory=list)
    guest_scope: bool = False
    roots: list[GuestScopeRoot] = Field(default_factory=list)
    guest_permissions: list[GuestNodePermission] = Field(default_factory=list)


class ProjectSummaryProjection(ProjectProjection):
    file_count: int = 0
    open_threads: int = 0
    current_user_role_key: str | None = None
    current_user_permissions: list[str] = Field(default_factory=list)
    last_activity_at: str
