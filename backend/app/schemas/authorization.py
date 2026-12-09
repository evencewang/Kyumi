from __future__ import annotations

from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


class RoleOptionProjection(BaseModel):
    model_config = ConfigDict(extra="forbid")

    key: str
    label: str
    description: str
    rank: int
    assignment_rule: str
    capability_keys: list[str] = Field(default_factory=list)


class PlanOptionProjection(BaseModel):
    model_config = ConfigDict(extra="forbid")

    key: str
    label: str


class PolicyRegistryProjection(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version: str
    organization_role_options: list[RoleOptionProjection] = Field(default_factory=list)
    plan_options: list[PlanOptionProjection] = Field(default_factory=list)


class DenialReasonProjection(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action_key: str
    reason_code: str
    message: str


class ActiveOrganizationAuthorizationProjection(BaseModel):
    model_config = ConfigDict(extra="forbid")

    organization_id: UUID
    affiliation_kind: str
    role_key: str | None = None
    capability_keys: list[str] = Field(default_factory=list)
    available_role_options: list[RoleOptionProjection] = Field(default_factory=list)
    denials: list[DenialReasonProjection] = Field(default_factory=list)


class ProjectAuthorizationProjection(BaseModel):
    model_config = ConfigDict(extra="forbid")

    organization_id: UUID
    project_id: UUID
    role_key: str | None = None
    capability_keys: list[str] = Field(default_factory=list)
    available_role_options: list[RoleOptionProjection] = Field(default_factory=list)
    denials: list[DenialReasonProjection] = Field(default_factory=list)
