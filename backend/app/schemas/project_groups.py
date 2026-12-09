from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator


class ProjectGroupWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
    description: str | None = Field(default=None, max_length=4000)
    visibility: Literal["just_me", "everyone"] = "just_me"


class ProjectGroupItem(BaseModel):
    id: UUID
    creator_user_id: UUID
    name: str
    description: str | None
    visibility: Literal["just_me", "everyone"]
    created_at: datetime
    updated_at: datetime
    project_count: int = 0
    can_manage: bool = False
    contains_project: bool | None = None
    version: int = 1
    creator_display_name: str | None = None
    project_ids: list[UUID] = Field(default_factory=list)


class ProjectGroupPage(BaseModel):
    items: list[ProjectGroupItem]
    total_count: int
    offset: int = 0
    can_create: bool = False


class ProjectGroupCreate(ProjectGroupWrite):
    project_ids: list[UUID] = Field(default_factory=list, max_length=1000)
    operation_id: UUID | None = None


class ProjectGroupPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)] | None = None
    description: str | None = Field(default=None, max_length=4000)
    visibility: Literal["just_me", "everyone"] | None = None
    expected_version: int | None = Field(default=None, ge=1)

    @model_validator(mode="after")
    def validate_fields(self):
        if not (self.model_fields_set & {"name", "description", "visibility"}):
            raise ValueError("Supply at least one property to change.")
        for key in ("name", "visibility"):
            if key in self.model_fields_set and getattr(self, key) is None:
                raise ValueError(f"{key} cannot be null.")
        return self


class ProjectGroupRestore(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)] | None = None
    expected_version: int | None = Field(default=None, ge=1)


class ProjectGroupRestoreResult(BaseModel):
    group: ProjectGroupItem
    restored_project_ids: list[UUID]
    omitted_membership_count: int
