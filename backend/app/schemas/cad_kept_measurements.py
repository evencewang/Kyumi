"""A person's kept measurements and Measure History on one file version (cad-lab-port-v2 card
6.3; design D8, 28.4A, R2-8A, R3-9A).

`GET /v1/files/{file_version_id}/cad-measurements` answers the caller's saved list for that file
version (an empty list and no bundle id when never saved) and `PUT` saves the whole list in one
call (the lab's `measurements.save(list)`, R3-9A). The list is the lab's own
(`measurement-history.js` records: the picked entities, the result, the frame, the method, notes,
the kept flag); the API keeps its shape loose (a list of at most 50 objects, at most 256 KiB, no
NaN) and the lab normalises what it reads. `bundleId` tags the list with the lab bundle id it was
made on: after a reconversion the viewer shows it once as made on an earlier conversion, then
clears it, unless the read carried it forward (`carriedForward`: the rebuilt bundle has the same
exact digest, so the list is answered re-tagged to it; decouple-cad-bundle-identity). The server
alone stamps `exactDigest`; a save never carries it. Organization and user identity come from the
authenticated principal, never the payload. Field names are camelCase on purpose: the lab's wire
contract.
"""
from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any

from pydantic import BaseModel, ConfigDict, Field, StrictStr, model_validator
from pydantic_core import PydanticCustomError

MAX_MEASUREMENTS = 50  # the lab's MEASUREMENT_HISTORY_LIMIT
MAX_LIST_BYTES = 256 * 1024
BundleId = Annotated[StrictStr, Field(pattern=r"^[0-9a-f]{64}$")]


class CadKeptMeasurementsSave(BaseModel):
    """The whole list, tagged with the conversion it was made on."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    bundleId: BundleId = Field(description="The lab bundle id the list was made on (the bundle read's bundleDigest).")
    measurements: list[dict[str, Any]] = Field(
        default_factory=list, max_length=MAX_MEASUREMENTS,
        description="The lab's measurement-history records, as the viewer keeps them (at most 50).",
    )

    @model_validator(mode="after")
    def _bounded(self) -> "CadKeptMeasurementsSave":
        import json

        try:
            size = len(json.dumps(self.measurements, separators=(",", ":"), allow_nan=False).encode("utf-8"))
        except ValueError as error:
            raise PydanticCustomError("measurements_invalid", "The measurements hold a value that is not JSON.") from error
        if size > MAX_LIST_BYTES:
            raise PydanticCustomError("measurements_too_large", "The measurements exceed 256 KiB.")
        return self


class CadKeptMeasurements(BaseModel):
    """The caller's saved list on one file version; empty, with no bundle id, when never saved."""

    model_config = ConfigDict(extra="forbid")

    fileVersionId: str
    bundleId: str | None = None
    measurements: list[dict[str, Any]] = Field(default_factory=list)
    updatedAt: datetime | None = None
    exactDigest: str | None = Field(
        default=None,
        description="The exact digest the server stamped the list with: that of the bundle it was saved on; "
        "null when the list is unstamped or was never saved.",
    )
    carriedForward: bool = Field(
        default=False,
        description="True when the list was made on an earlier bundle with the same exact digest as the served "
        "bundle, and is answered re-tagged to the served bundle.",
    )
