from __future__ import annotations

from typing import Protocol

from sqlalchemy import false
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.elements import ColumnElement

from app.api.contracts import VersionedApiError
from app.authorization.engine import (
    PolicyDecision,
    PolicyEvaluator,
    PolicyOutcome,
    PolicyRequest,
    VisibilityScope,
)


class InTransactionPolicy(Protocol):
    async def evaluate_in_transaction(
        self,
        session: AsyncSession,
        request: PolicyRequest,
    ) -> PolicyDecision: ...


class TransactionPolicyAuthorizer:
    """Evaluate policy facts inside the domain command's active transaction."""

    def __init__(self, evaluator: PolicyEvaluator | None = None) -> None:
        self._evaluator = evaluator or PolicyEvaluator()

    async def evaluate_in_transaction(
        self,
        session: AsyncSession,
        request: PolicyRequest,
    ) -> PolicyDecision:
        if not session.in_transaction():
            raise RuntimeError("Authorization requires an active command transaction")
        decision = self._evaluator.evaluate(request)
        if decision.allowed:
            # Only a permitted, successfully committed organization operation
            # can establish audit session provenance. Bootstrap listing is
            # excluded at the unit-of-work boundary.
            info = getattr(session, "info", None)
            if isinstance(info, dict):
                info["kyumi.authorized_org_access"] = True
        return decision


def policy_error(decision: PolicyDecision) -> VersionedApiError:
    if decision.outcome is PolicyOutcome.NOT_FOUND:
        return VersionedApiError(
            404,
            "RESOURCE_NOT_FOUND",
            "The requested resource was not found.",
        )
    if decision.outcome is PolicyOutcome.FORBIDDEN:
        return VersionedApiError(
            403,
            decision.reason_code,
            decision.safe_message,
        )
    raise ValueError("Allowed decisions do not translate to an API error")


def require_allowed(decision: PolicyDecision) -> PolicyDecision:
    if not decision.allowed:
        raise policy_error(decision)
    return decision


def compile_visibility_predicates(
    scope: VisibilityScope,
    *,
    organization_column: ColumnElement[object],
    project_column: ColumnElement[object] | None = None,
    resource_column: ColumnElement[object] | None = None,
) -> tuple[ColumnElement[bool], ...]:
    """Compile a bounded scope for list/count/page SQL instead of post-filtering."""

    predicates: list[ColumnElement[bool]] = [
        organization_column == scope.organization_id
    ]
    if scope.project_ids is not None:
        predicates.append(
            false()
            if not scope.project_ids
            else project_column.in_(scope.project_ids)
            if project_column is not None
            else false()
        )
    if scope.resource_ids is not None:
        predicates.append(
            false()
            if not scope.resource_ids
            else resource_column.in_(scope.resource_ids)
            if resource_column is not None
            else false()
        )
    return tuple(predicates)
