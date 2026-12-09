from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime
from enum import StrEnum
from uuid import UUID

from app.authorization.registry import (
    AssignmentRule,
    DEFAULT_POLICY_REGISTRY,
    GUEST_COMMENT_PRESET_ACTION_KEYS,
    PolicyConfigurationError,
    PolicyRegistry,
    PolicyScope,
)


class AffiliationKind(StrEnum):
    MEMBER = "member"
    GUEST = "guest"
    NONE = "none"


class ResourceKind(StrEnum):
    ORGANIZATION = "organization"
    PROJECT = "project"
    FILE = "file"


class PolicyOutcome(StrEnum):
    ALLOW = "allow"
    FORBIDDEN = "forbidden"
    NOT_FOUND = "not_found"


@dataclass(frozen=True, slots=True)
class PrincipalFacts:
    account_id: UUID
    active_organization_id: UUID
    affiliation_kind: AffiliationKind
    guest_project_ids: frozenset[UUID] = frozenset()
    guest_access_expires_at: datetime | None = None
    guest_comment_project_ids: frozenset[UUID] = frozenset()
    guest_comment_expires_at: datetime | None = None


@dataclass(frozen=True, slots=True)
class ResourceFacts:
    organization_id: UUID
    kind: ResourceKind
    project_id: UUID | None = None
    resource_id: UUID | None = None
    visible: bool = True


@dataclass(frozen=True, slots=True)
class RoleFacts:
    org_role_key: str | None = None


@dataclass(frozen=True, slots=True)
class PlanFacts:
    plan_key: str = "plan.core"
    exhausted_limit_keys: frozenset[str] = frozenset()
    grandfathered_entitlement_keys: frozenset[str] = frozenset()


@dataclass(frozen=True, slots=True)
class QuickReviewFacts:
    created_by: UUID
    state: str
    expires_at: datetime
    now: datetime


PRIVATE_CONTENT_ACTIONS = frozenset({
    "quick_review.use", "files.read", "files.write",
    "threads.read", "threads.comment", "threads.write",
})


@dataclass(frozen=True, slots=True)
class PolicyRequest:
    principal: PrincipalFacts
    resource: ResourceFacts
    action_key: str
    roles: RoleFacts = RoleFacts()
    plan: PlanFacts = PlanFacts()
    project_archived: bool = False
    quick_review: QuickReviewFacts | None = None


@dataclass(frozen=True, slots=True)
class PolicyDecision:
    outcome: PolicyOutcome
    reason_code: str
    safe_message: str
    effective_role_key: str | None
    capability_keys: tuple[str, ...]
    evidence: tuple[str, ...]

    @property
    def allowed(self) -> bool:
        return self.outcome is PolicyOutcome.ALLOW


@dataclass(frozen=True, slots=True)
class VisibilityScope:
    organization_id: UUID
    project_ids: frozenset[UUID] | None = None
    resource_ids: frozenset[UUID] | None = None

    @classmethod
    def empty(cls, organization_id: UUID) -> VisibilityScope:
        return cls(
            organization_id=organization_id,
            project_ids=frozenset(),
            resource_ids=frozenset(),
        )

    def contains(self, resource: ResourceFacts) -> bool:
        if resource.organization_id != self.organization_id or not resource.visible:
            return False
        if self.project_ids is not None:
            if resource.project_id is None or resource.project_id not in self.project_ids:
                return False
        if self.resource_ids is not None and resource.kind is ResourceKind.FILE:
            return resource.resource_id is not None and resource.resource_id in self.resource_ids
        return True


def _not_found(reason: str = "RESOURCE_NOT_VISIBLE") -> PolicyDecision:
    return PolicyDecision(
        outcome=PolicyOutcome.NOT_FOUND,
        reason_code=reason,
        safe_message="The requested resource was not found.",
        effective_role_key=None,
        capability_keys=(),
        evidence=("visibility:denied",),
    )


def _effective_member_capabilities(
    registry: PolicyRegistry,
    action_scope: PolicyScope,
    roles: RoleFacts,
) -> tuple[str | None, frozenset[str], tuple[str, ...]]:
    """A member's capabilities come from their org role alone: its org
    actions, or for a project action the project actions it grants in every
    project of the org. No project role, mapping or override exists."""

    if roles.org_role_key is None:
        return None, frozenset(), ("role:none",)
    role = registry.role(roles.org_role_key)
    if role.scope is not PolicyScope.ORGANIZATION:
        raise PolicyConfigurationError(
            f"Project role used as organization role: {role.key}"
        )
    if role.assignment_rule is AssignmentRule.GRANT_ONLY:
        raise PolicyConfigurationError(f"Grant-only role used as organization membership: {role.key}")
    if action_scope is PolicyScope.ORGANIZATION:
        return role.key, role.action_keys, (f"role:{role.key}",)
    return role.key, role.project_action_keys, (f"role:{role.key}",)


def _apply_plan(
    registry: PolicyRegistry,
    plan_facts: PlanFacts,
    capabilities: frozenset[str],
    requested_action_key: str,
) -> tuple[frozenset[str], str | None]:
    plan = registry.plan(plan_facts.plan_key)
    unknown_entitlements = plan_facts.grandfathered_entitlement_keys.difference(
        registry.entitlements
    )
    if unknown_entitlements:
        raise PolicyConfigurationError(
            f"Unknown grandfathered entitlement: {sorted(unknown_entitlements)[0]}"
        )
    plan_limit_keys = {limit.key for limit in plan.limits}
    unknown_limits = plan_facts.exhausted_limit_keys.difference(plan_limit_keys)
    if unknown_limits:
        raise PolicyConfigurationError(
            f"Unknown exhausted plan limit: {sorted(unknown_limits)[0]}"
        )
    entitlements = plan.entitlement_keys | plan_facts.grandfathered_entitlement_keys
    filtered: set[str] = set()
    blocked_reason: str | None = None
    for action_key in capabilities:
        action = registry.action(action_key)
        if action.required_entitlement and action.required_entitlement not in entitlements:
            if action_key == requested_action_key:
                blocked_reason = "PLAN_ENTITLEMENT_REQUIRED"
            continue
        if action.blocking_limit_key in plan_facts.exhausted_limit_keys:
            if action_key == requested_action_key:
                blocked_reason = "PLAN_LIMIT_REACHED"
            continue
        filtered.add(action_key)
    return frozenset(filtered), blocked_reason


def visibility_scope_for(request: PolicyRequest) -> VisibilityScope:
    if request.principal.affiliation_kind is AffiliationKind.MEMBER:
        return VisibilityScope(request.principal.active_organization_id)
    if request.principal.affiliation_kind is AffiliationKind.GUEST:
        deadline = request.principal.guest_access_expires_at
        if deadline is None or deadline <= datetime.now(UTC):
            return VisibilityScope.empty(request.principal.active_organization_id)
        if request.resource.kind is ResourceKind.ORGANIZATION and request.principal.guest_project_ids:
            return VisibilityScope(request.principal.active_organization_id)
        return VisibilityScope(request.principal.active_organization_id,
                               project_ids=request.principal.guest_project_ids)
    return VisibilityScope.empty(request.principal.active_organization_id)


class PolicyEvaluator:
    """Pure backend decision owner. Repositories supply current, locked facts."""

    def __init__(self, registry: PolicyRegistry = DEFAULT_POLICY_REGISTRY) -> None:
        self.registry = registry

    def evaluate(self, request: PolicyRequest) -> PolicyDecision:
        action = self.registry.action(request.action_key)
        if request.principal.active_organization_id != request.resource.organization_id:
            return _not_found()
        if not visibility_scope_for(request).contains(request.resource):
            return _not_found()
        if request.quick_review is not None:
            facts = request.quick_review
            role, org_capabilities, evidence = _effective_member_capabilities(
                self.registry, PolicyScope.ORGANIZATION, request.roles,
            )
            if (
                request.principal.affiliation_kind is not AffiliationKind.MEMBER
                or facts.created_by != request.principal.account_id
                or facts.state != "unassigned"
                or facts.expires_at <= facts.now
                or "quick_review.use" not in org_capabilities
            ):
                return _not_found()
            capabilities, plan_reason = _apply_plan(
                self.registry, request.plan, PRIVATE_CONTENT_ACTIONS, action.key,
            )
            allowed = action.key in capabilities
            return PolicyDecision(
                outcome=PolicyOutcome.ALLOW if allowed else PolicyOutcome.FORBIDDEN,
                reason_code="ALLOWED" if allowed else (plan_reason or action.denial_code),
                safe_message="Allowed." if allowed else action.safe_message,
                effective_role_key=role,
                capability_keys=tuple(sorted(capabilities)),
                evidence=(*evidence, "owner:private-quick-review"),
            )
        if action.scope is PolicyScope.PROJECT and request.resource.project_id is None:
            raise PolicyConfigurationError(
                f"Project action {action.key} requires project resource facts"
            )

        if request.principal.affiliation_kind is AffiliationKind.MEMBER:
            role_key, capabilities, evidence = _effective_member_capabilities(
                self.registry,
                action.scope,
                request.roles,
            )
        elif request.principal.affiliation_kind is AffiliationKind.GUEST:
            role = self.registry.role("org.guest")
            if role.assignment_rule is not AssignmentRule.GRANT_ONLY:
                raise PolicyConfigurationError("Guest access requires a grant-only role")
            role_key = role.key
            capabilities = role.action_keys if action.scope is PolicyScope.ORGANIZATION else role.project_action_keys
            if (action.scope is PolicyScope.PROJECT
                and request.resource.project_id in request.principal.guest_comment_project_ids
                and request.principal.guest_comment_expires_at is not None
                and request.principal.guest_comment_expires_at > datetime.now(UTC)):
                capabilities = capabilities | GUEST_COMMENT_PRESET_ACTION_KEYS
            evidence = ("grant:accepted-project-invitation",)
        else:
            role_key = None
            capabilities = frozenset()
            evidence = ("affiliation:none",)

        capabilities, plan_reason = _apply_plan(
            self.registry,
            request.plan,
            capabilities,
            action.key,
        )
        archived_write = False
        if request.project_archived and action.scope is PolicyScope.PROJECT:
            # Semantic actions, not HTTP verbs: viewer reads may use POST.
            readable = frozenset({"project.read", "project.members.read", "files.read", "threads.read", "reviews.read", "project.delete"})
            archived_write = action.key in capabilities and action.key not in readable
            capabilities = capabilities & readable
        sorted_capabilities = tuple(sorted(capabilities))
        if action.key in capabilities:
            return PolicyDecision(
                outcome=PolicyOutcome.ALLOW,
                reason_code="ALLOWED",
                safe_message="Allowed.",
                effective_role_key=role_key,
                capability_keys=sorted_capabilities,
                evidence=(
                    f"affiliation:{request.principal.affiliation_kind.value}",
                    *evidence,
                    f"plan:{request.plan.plan_key}",
                ),
            )
        return PolicyDecision(
            outcome=PolicyOutcome.FORBIDDEN,
            reason_code="PROJECT_ARCHIVED" if archived_write else (plan_reason or action.denial_code),
            safe_message=(
                "Restore this archived project before making changes."
                if archived_write else "This action is not available on the organization's current plan."
                if plan_reason
                else action.safe_message
            ),
            effective_role_key=role_key,
            capability_keys=sorted_capabilities,
            evidence=(
                f"affiliation:{request.principal.affiliation_kind.value}",
                *evidence,
                f"plan:{request.plan.plan_key}",
            ),
        )
