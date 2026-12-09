"""POST /v1/files/{file_version_id}/cad-bundle/queries: the lab's own measuring request and answer
(cad-lab-port-v2 design D6, CC31, R2-13A).

The body is the request `kyumi_cad_service.measure.measure()` takes, passed through: the API checks
only its size (16 KiB, the lab's own cap), `bundleId` (the lab bundle id the viewer displays, which is
the row's `bundle_digest`), `generation` (the lab's, equal to `bundleId`) and `operation` (one of the
lab's eight request operations; the versioned `inspect` and `angle` are the capabilities `inspect_v1`,
`angle_v1` and `point_reference_v1`); every other field goes to the lab unchecked and the lab validates it. The answer is the
lab's result or its `{ok: false, code, error, reason?, entity?}` failure, unchanged, with the lab's
status (200 when `ok`, 422 otherwise). Field names are camelCase on purpose: they are the lab's wire
contract. Card 6.1 reshapes nothing here; it connects the lab's code in the service.
"""

from __future__ import annotations

from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictInt, StrictStr, model_validator
from pydantic_core import PydanticCustomError

from app.geometry_query.contract import OPERATIONS

MAX_BODY_BYTES = 16 * 1024
GENERATION_MISMATCH = "generation_mismatch"

Operation = Literal[
    "references", "reference_frame", "aggregate_length", "aggregate_area", "inspect",
    "angle", "properties", "section_profile_v1",
]
assert set(Operation.__args__) == set(OPERATIONS)  # type: ignore[attr-defined]

BundleId = Annotated[StrictStr, Field(pattern=r"^[0-9a-f]{64}$")]


class CadQueryRequest(BaseModel):
    """The lab's measuring request (`kyumi_cad_service` `POST /api/measure`), with the fields the API
    reads named; the rest passes through to the lab."""

    model_config = ConfigDict(extra="allow")

    contractVersion: StrictInt = Field(default=1, description="The lab's measuring contract version (1).")
    bundleId: BundleId = Field(description="The lab bundle id the viewer displays (the bundle read's bundleDigest).")
    generation: BundleId | None = Field(
        default=None, description="The lab's geometry generation; equal to bundleId (the lab answers stale otherwise).")
    operation: Operation = Field(description="One of the lab's measuring operations.")

    @model_validator(mode="after")
    def _generation_matches(self) -> "CadQueryRequest":
        if self.generation is not None and self.generation != self.bundleId:
            raise PydanticCustomError(GENERATION_MISMATCH, "generation must equal bundleId.")
        return self

    def lab_request(self) -> dict[str, Any]:
        """The body as the lab receives it: every field sent, `generation` filled in."""
        body = self.model_dump(mode="json", exclude_none=True)
        body.setdefault("generation", self.bundleId)
        return body


class CadQueryResponse(BaseModel):
    """The lab's answer, unchanged: a result (`ok: true`, `operation`, `bundleId`, `generation`, the
    operation's fields) or a failure (`ok: false`, `code` in invalid, unsupported, unavailable, stale,
    `error`, optional `reason` and `entity`). Never a storage link. Model millimetres."""

    model_config = ConfigDict(extra="allow")

    ok: bool
