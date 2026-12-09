"""The shared Up and Front of one file revision (OpenSpec change view-cube-axes, design 1; KYU-302).

`GET /v1/file-versions/{id}/orientation` answers the revision's orientation for anyone who may read
the file, with who set it and when, and `canEdit` (the caller holds `files.write`); a revision
nobody turned answers the default, +Z up and -Y front, with `setBy` and `setAt` null.
`PUT` the same path `{up, front}` saves it for everyone on the file (anyone with `files.write`, on
any revision); saving the default removes the stored value. Front must be square to Up (422 when
it is on Up's axis). Field names are camelCase on purpose: the viewer's wire contract.
"""
from __future__ import annotations

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, model_validator
from pydantic_core import PydanticCustomError

Axis = Literal["+X", "-X", "+Y", "-Y", "+Z", "-Z"]
DEFAULT_UP: Axis = "+Z"
DEFAULT_FRONT: Axis = "-Y"
SOMEONE = "Someone"


class CadOrientationSetBy(BaseModel):
    """Who last changed the orientation: the person's id (null once their account is gone) and
    their profile name ("Someone" when it is empty or missing)."""

    model_config = ConfigDict(extra="forbid")

    id: UUID | None = None
    name: str


class CadOrientationV1(BaseModel):
    model_config = ConfigDict(extra="forbid")

    up: Axis
    front: Axis
    setBy: CadOrientationSetBy | None = None
    setAt: datetime | None = None
    canEdit: bool


class SaveCadOrientation(BaseModel):
    """The new Up and Front; the default (+Z, -Y) resets the revision."""

    model_config = ConfigDict(extra="forbid")

    up: Axis
    front: Axis

    @model_validator(mode="after")
    def _front_square_to_up(self) -> "SaveCadOrientation":
        if self.up[1] == self.front[1]:
            raise PydanticCustomError("front_on_up_axis", "Front must be square to Up.")
        return self

    @property
    def is_default(self) -> bool:
        return (self.up, self.front) == (DEFAULT_UP, DEFAULT_FRONT)
