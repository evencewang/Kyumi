from __future__ import annotations

from app.authorization.registry import (
    DEFAULT_POLICY_REGISTRY,
    PolicyRegistry,
    PolicyScope,
)
from app.schemas.authorization import (
    PlanOptionProjection,
    PolicyRegistryProjection,
    RoleOptionProjection,
)


def _role_option(role: object) -> RoleOptionProjection:
    return RoleOptionProjection.model_validate(
        {
            "key": getattr(role, "key"),
            "label": getattr(role, "label"),
            "description": getattr(role, "description"),
            "rank": getattr(role, "rank"),
            "assignment_rule": getattr(role, "assignment_rule"),
            "capability_keys": sorted(getattr(role, "action_keys")),
        }
    )


def build_registry_projection(
    registry: PolicyRegistry = DEFAULT_POLICY_REGISTRY,
) -> PolicyRegistryProjection:
    organization_roles = [
        _role_option(role)
        for role in registry.roles_for_scope(PolicyScope.ORGANIZATION)
    ]
    return PolicyRegistryProjection(
        version=registry.version,
        organization_role_options=organization_roles,
        plan_options=[
            PlanOptionProjection(key=plan.key, label=plan.label)
            for plan in registry.plans.values()
        ],
    )
