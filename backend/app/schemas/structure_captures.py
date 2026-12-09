from datetime import datetime
from typing import Annotated, Literal, TypeAlias
from uuid import UUID

from pydantic import BaseModel, Field, RootModel


StructureSnapshotState: TypeAlias = Literal[
    "captured", "unavailable", "initial_open", "not_applicable"
]


class SnapshotUsageProjection(BaseModel):
    usage_id: UUID
    parent_assembly_part_id: UUID
    child_part_id: UUID
    quantity: int = Field(ge=1, le=2147483647)
    usage_row_version: int = Field(ge=1)
    occurrence_name: str | None
    reference_designator: str | None
    local_transform: list[float]
    sort_order: int


class SnapshotDefinitionProjection(BaseModel):
    part_id: UUID
    kind: Literal["part", "assembly"]
    name: str
    part_number: str | None
    deleted: bool


class CapturedStructureProjection(BaseModel):
    state: Literal["captured"]
    release_node_id: UUID
    root_part_id: UUID
    captured_at: datetime
    usages: list[SnapshotUsageProjection]
    definitions: list[SnapshotDefinitionProjection]


class UnavailableStructureProjection(BaseModel):
    state: Literal["unavailable"]
    release_node_id: UUID
    root_part_id: UUID
    reason: Literal["legacy_uncaptured"]


class InitialOpenStructureProjection(BaseModel):
    state: Literal["initial_open"]
    release_node_id: UUID
    root_part_id: UUID


class ReleaseStructureSnapshotProjection(
    RootModel[
        Annotated[
            CapturedStructureProjection
            | UnavailableStructureProjection
            | InitialOpenStructureProjection,
            Field(discriminator="state"),
        ]
    ]
):
    pass
