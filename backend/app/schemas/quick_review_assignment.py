from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.schemas.project_access import CreateProjectCommand, create_command_payload


class QuickReviewAssignCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    project_id: UUID | None = None
    new_project: CreateProjectCommand | None = None
    part_name: str = Field(min_length=1, max_length=255)
    part_number: str | None = Field(default=None, max_length=255)
    expected_destination_state: Literal["pristine", "initialized"]
    structure_version: str | None = None

    @field_validator("part_name")
    @classmethod
    def name_required(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Part name is required")
        return value.strip()

    @model_validator(mode="after")
    def one_destination(self):
        if (self.project_id is None) == (self.new_project is None):
            raise ValueError("Choose an existing or new project")
        if self.project_id is not None and not self.structure_version:
            raise ValueError("Preview the existing destination before assigning")
        if self.new_project is not None and (self.expected_destination_state != "pristine" or self.structure_version is not None):
            raise ValueError("A new project starts pristine")
        # Quick Review mints the master's revision with its placements, so the
        # project window's first-revision keys (batch 03, 03h) do not apply.
        if self.new_project is not None and (
            self.new_project.starting_revision != 1
            or self.new_project.drawing_file is not None
            or self.new_project.related_files
        ):
            raise ValueError("A Quick Review project takes no starting revision or files")
        return self

    def fingerprint_payload(self) -> dict[str, object]:
        """The command as its fingerprint reads it: a new project's batch 03
        keys left out at their defaults, so a body sent before them replays."""

        payload = self.model_dump(mode="json")
        if self.new_project is not None:
            payload["new_project"] = create_command_payload(self.new_project)
        return payload


class QuickReviewAssignmentPreview(BaseModel):
    project_id: UUID | None
    destination_state: Literal["pristine", "initialized"]
    structure_version: str | None
    readiness: str
    can_assign: bool
    can_create_project: bool


class QuickReviewAssignmentResult(BaseModel):
    quick_review_item_id: UUID
    file_id: UUID
    file_version_id: UUID
    project_id: UUID
    part_id: UUID
    part_release_id: UUID
    part_checkin_id: UUID
    created_root_release_id: UUID | None
    root_part_id: UUID
    current_root_release_id: UUID
    usage_id: UUID | None
    placement: Literal["placed", "unplaced"]
    part_revision_number: Literal[1] = 1
    structure_version: str
    operation_id: UUID
    assigned_at: datetime
