from __future__ import annotations

from enum import StrEnum

from pydantic import BaseModel, ConfigDict, Field


class ClientErrorKind(StrEnum):
    REACT_RENDER = "react_render"


class ClientErrorCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")

    incident_id: str = Field(min_length=1, max_length=100)
    kind: ClientErrorKind
    message: str = Field(min_length=1, max_length=2_000)
    stack: str | None = Field(default=None, max_length=12_000)
    component_stack: str | None = Field(default=None, max_length=12_000)
    route_path: str = Field(min_length=1, max_length=500, pattern=r"^/")
