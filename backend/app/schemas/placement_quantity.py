"""Atomic identity/selected-placement edit, with strict wire values."""
from __future__ import annotations

from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.api.contracts import VersionedApiError
from app.schemas.product_structure import StructureUsageProjection

MAX_QUANTITY = 2147483647
QUANTITY_LINE = "Enter a whole number of 1 or more."
QUANTITY_OVERFLOW_LINE = "Enter a quantity of 2,147,483,647 or less."


class EditPartPlacementCommand(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    parent_assembly_part_id: UUID
    occurrence_context: list[UUID] = Field(min_length=1)
    name: str = Field(min_length=1, max_length=300)
    part_number: str | None = Field(max_length=100)
    quantity: int = Field(strict=True, ge=1, le=MAX_QUANTITY)
    expected_identity_version: str = Field(pattern=r"^[1-9][0-9]{0,18}$")
    expected_usage_row_version: int = Field(strict=True, ge=1)

    @field_validator("quantity", mode="before")
    @classmethod
    def strict_quantity(cls, value: object) -> int:
        details = {"field": "quantity", "min": 1, "max": MAX_QUANTITY}
        if type(value) is not int or value < 1:
            raise VersionedApiError(422, "INVALID_QUANTITY", QUANTITY_LINE, details)
        if value > MAX_QUANTITY:
            raise VersionedApiError(422, "QUANTITY_OUT_OF_RANGE", QUANTITY_OVERFLOW_LINE, details)
        return value

    @field_validator("name")
    @classmethod
    def normalize_name(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("A node name cannot be blank.")
        return value

    @field_validator("part_number")
    @classmethod
    def normalize_part_number(cls, value: str | None) -> str | None:
        return value.strip() or None if value is not None else None

    @field_validator("expected_identity_version")
    @classmethod
    def bounded_version(cls, value: str) -> str:
        if int(value) > 9223372036854775807:
            raise ValueError("Identity version is out of range.")
        return value


class PartIdentityProjection(BaseModel):
    part_id: UUID
    name: str
    part_number: str | None
    identity_version: str = Field(pattern=r"^[1-9][0-9]{0,18}$")


class EditPartPlacementResult(BaseModel):
    operation_id: UUID
    part: PartIdentityProjection
    usage: StructureUsageProjection
    structure_version: str
    changed: bool
