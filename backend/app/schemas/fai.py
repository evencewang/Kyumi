from __future__ import annotations

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


FaiStatus = Literal["draft", "submitted", "approved", "rejected", "superseded"]
FaiDecision = Literal["pass", "fail", "pass_with_deviation", "pass_with_waiver"]


class _ClosedModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class FaiReport(_ClosedModel):
    id: UUID
    project_id: UUID
    milestone_id: UUID
    file_version_id: UUID
    external_contact_id: UUID | None = None
    tool_version: str
    report_number: int
    status: FaiStatus
    decision: FaiDecision | None = None
    decided_by: UUID | None = None
    decided_at: datetime | None = None
    created_by: UUID | None = None
    created_at: datetime
    updated_at: datetime
    aggregate_version: int = Field(ge=1)


class FaiReportPage(_ClosedModel):
    items: list[FaiReport]
    next_cursor: str | None = None


class FaiCharacteristic(_ClosedModel):
    id: UUID
    report_id: UUID
    sequence: int
    feature_label: str
    drawing_zone: str | None = None
    nominal: float | None = None
    tolerance_plus: float | None = None
    tolerance_minus: float | None = None
    unit: str
    measurement_method: str | None = None
    is_critical: bool
    annotation_id: UUID | None = None
    created_at: datetime


class FaiMeasurement(_ClosedModel):
    id: UUID
    characteristic_id: UUID
    measured_value: float | None = None
    is_pass: bool | None = None
    deviation_note: str | None = None
    measured_by: UUID | None = None
    measured_at: datetime | None = None
    created_at: datetime
    updated_at: datetime


class FaiCharacteristicWithMeasurement(_ClosedModel):
    characteristic: FaiCharacteristic
    measurement: FaiMeasurement | None = None


class FaiReportDetail(_ClosedModel):
    report: FaiReport
    characteristics: list[FaiCharacteristicWithMeasurement]


class CreateFaiReportRequest(_ClosedModel):
    milestone_id: UUID
    file_version_id: UUID
    external_contact_id: UUID | None = None
    tool_version: str = Field(min_length=1, max_length=100)
    supersede_id: UUID | None = None
    supersede_expected_version: int | None = Field(default=None, ge=1)


class PutFaiCharacteristicRequest(_ClosedModel):
    sequence: int = Field(ge=1)
    feature_label: str = Field(min_length=1, max_length=2_000)
    drawing_zone: str | None = Field(default=None, max_length=500)
    nominal: float | None = None
    tolerance_plus: float | None = None
    tolerance_minus: float | None = None
    unit: str = Field(default="mm", min_length=1, max_length=100)
    measurement_method: str | None = Field(default=None, max_length=2_000)
    is_critical: bool = False
    annotation_id: UUID | None = None


class FaiCharacteristicMutationResult(_ClosedModel):
    characteristic: FaiCharacteristic
    report_id: UUID
    aggregate_version: int = Field(ge=1)


class PutFaiMeasurementRequest(_ClosedModel):
    measured_value: float | None = None
    is_pass: bool | None = None
    deviation_note: str | None = Field(default=None, max_length=12_000)


class FaiMeasurementMutationResult(_ClosedModel):
    measurement: FaiMeasurement
    report_id: UUID
    aggregate_version: int = Field(ge=1)


class FaiReportVersion(_ClosedModel):
    report_id: UUID
    aggregate_version: int = Field(ge=1)


class CreateFaiReportResult(_ClosedModel):
    report: FaiReport
    superseded_report: FaiReportVersion | None = None


class EmptyFaiCommand(_ClosedModel):
    pass


class DecideFaiReportRequest(_ClosedModel):
    decision: FaiDecision
