from typing import Literal

from pydantic import BaseModel, ConfigDict


class AuthLogoutCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")

    scope: Literal["global"]


class AuthLogoutResult(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: Literal["confirmed"] = "confirmed"
    outcome: Literal["provider_confirmed", "already_ended"]
