"""The per-user MNT children-shown-per-parent default (#72).

One scalar preference: how many children the tree draws per parent before
"show more". Values are the strict integers 2..8, default 5. The response
carries only the count; organization and user identity come from the
authenticated principal, never the payload.
"""

from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field, StrictInt


class MntChildCountPreference(BaseModel):
    """The caller's own default, exactly and only the count."""

    model_config = ConfigDict(extra="forbid")

    children_per_parent: int = Field(ge=2, le=8)


class SaveMntChildCountPreferenceCommand(BaseModel):
    """The only accepted PUT body: the strict integer count, 2..8."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    children_per_parent: StrictInt = Field(ge=2, le=8)
