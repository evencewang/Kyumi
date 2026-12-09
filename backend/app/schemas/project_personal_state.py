from __future__ import annotations

from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, model_validator

PreferenceField = Literal[
    "projectFilters.ownerIds", "projectFilters.updated", "projectFilters.groupIds",
    "partFilters.kinds", "partFilters.projectIds", "partFilters.updated",
    "projects.sort", "projects.density", "projects.groupBy", "projects.columns",
    "parts.sort", "parts.density", "parts.columns", "parts.collapsed",
]
StringList = Annotated[list[Annotated[str, Field(min_length=1, max_length=4096)]], Field(max_length=2000)]
Updated = Literal["any", "7d", "30d"]
Density = Literal["roomy", "compact"]
ProjectColumns = list[Literal["pn", "rev", "owner", "updated", "group", "parts"]]
PartColumns = list[Literal["pn", "project", "rev", "updated", "parent"]]


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ProjectFilters(StrictModel):
    ownerIds: StringList = Field(default_factory=list)
    updated: Updated = "any"
    groupIds: StringList = Field(default_factory=list)


class PartFilters(StrictModel):
    kinds: list[Literal["part", "subassembly"]] = Field(default_factory=list, max_length=2)
    projectIds: StringList = Field(default_factory=list)
    updated: Updated = "any"


class ProjectsPreferences(StrictModel):
    sort: Literal["updated", "name", "owner", "created"] = "updated"
    density: Density = "roomy"
    groupBy: Literal["none", "owner", "group"] = "none"
    columns: ProjectColumns = Field(default_factory=lambda: ["pn", "rev", "owner", "updated"], max_length=6)


class PartsPreferences(StrictModel):
    sort: Literal["updated", "name", "assembly"] = "updated"
    density: Density = "roomy"
    columns: PartColumns = Field(default_factory=lambda: ["pn", "project", "rev", "updated"], max_length=5)
    collapsed: StringList = Field(default_factory=list)


class ProjectViewPreferences(StrictModel):
    projectFilters: ProjectFilters = Field(default_factory=ProjectFilters)
    partFilters: PartFilters = Field(default_factory=PartFilters)
    projects: ProjectsPreferences = Field(default_factory=ProjectsPreferences)
    parts: PartsPreferences = Field(default_factory=PartsPreferences)


class RecentProject(StrictModel):
    id: UUID
    name: str


class ProjectPersonalState(StrictModel):
    preferences_initialized: bool
    recents_initialized: bool
    preferences: ProjectViewPreferences
    field_versions: dict[PreferenceField, int]
    recents: list[RecentProject]


class InitializeProjectPersonalState(StrictModel):
    preferences: ProjectViewPreferences | None = None
    recent_project_ids: list[UUID] | None = Field(default=None, max_length=3)

    @model_validator(mode="after")
    def supplied_section(self):
        if self.preferences is None and self.recent_project_ids is None:
            raise ValueError("At least one section must be supplied.")
        return self


class PatchProjectViewPreferences(StrictModel):
    changes: dict[PreferenceField, Any] = Field(min_length=1, max_length=14)
    expected_versions: dict[PreferenceField, Annotated[int, Field(strict=True, ge=0)]]

    @model_validator(mode="after")
    def valid_fields(self):
        if self.changes.keys() != self.expected_versions.keys():
            raise ValueError("Expected versions must match the changed fields exactly.")
        for path, value in self.changes.items():
            section, field = path.split(".")
            section_model = ProjectViewPreferences.model_fields[section].annotation
            descriptor = section_model.model_fields[field]
            annotation = Annotated[descriptor.annotation, *descriptor.metadata] if descriptor.metadata else descriptor.annotation
            adapter = TypeAdapter(annotation)
            self.changes[path] = adapter.validate_python(value, strict=True)
        return self


class RememberRecentProject(StrictModel):
    project_id: UUID
