from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum
from typing import Annotated, Awaitable, Callable

from fastapi import Depends

from app.api.dependencies import require_supabase_user
from app.auth import InteractiveUserPrincipal
from app.authorization.registry import DEFAULT_POLICY_REGISTRY, PolicyRegistry
from app.core.runtime_database import RuntimeDatabase, get_runtime_database
from app.core.unit_of_work import principal_transaction


class RouteRequirementOperator(StrEnum):
    ALL = "all"
    ANY = "any"


@dataclass(frozen=True, slots=True)
class DeclaredRouteRequirement:
    principal: InteractiveUserPrincipal
    action_keys: tuple[str, ...]
    operator: RouteRequirementOperator


RouteRequirementDependency = Callable[..., Awaitable[DeclaredRouteRequirement]]


async def require_active_organization(
    principal: Annotated[
        InteractiveUserPrincipal,
        Depends(require_supabase_user),
    ],
    database: Annotated[RuntimeDatabase, Depends(get_runtime_database)],
) -> InteractiveUserPrincipal:
    """Validate the selected affiliation; command transactions recheck it."""

    async with principal_transaction(database, principal):
        pass
    return principal


def declare_route_actions(
    *action_keys: str,
    operator: RouteRequirementOperator = RouteRequirementOperator.ALL,
    registry: PolicyRegistry = DEFAULT_POLICY_REGISTRY,
) -> RouteRequirementDependency:
    """Declare coarse route intent; resource checks still occur in-transaction."""

    if not action_keys:
        raise ValueError("A route requirement needs at least one action")
    if len(action_keys) != len(set(action_keys)):
        raise ValueError("A route requirement cannot repeat an action")
    for action_key in action_keys:
        registry.action(action_key)

    async def dependency(
        principal: Annotated[
            InteractiveUserPrincipal,
            Depends(require_active_organization),
        ],
    ) -> DeclaredRouteRequirement:
        return DeclaredRouteRequirement(
            principal=principal,
            action_keys=tuple(action_keys),
            operator=operator,
        )

    return dependency
