from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum
from types import MappingProxyType
from typing import Iterable, Mapping, Sequence


class PolicyConfigurationError(RuntimeError):
    """Raised before serving when policy definitions cannot be reconciled."""


class PolicyScope(StrEnum):
    ORGANIZATION = "org"
    PROJECT = "project"


class AssignmentRule(StrEnum):
    STANDARD = "standard"
    OWNERSHIP_TRANSFER_ONLY = "ownership_transfer_only"
    GRANT_ONLY = "grant_only"


class LimitEnforcement(StrEnum):
    BLOCKING = "blocking"
    WARNING_ONLY = "warning_only"
    VISIBILITY_ONLY = "visibility_only"
    METERED = "metered"


@dataclass(frozen=True, slots=True)
class ActionDefinition:
    key: str
    scope: PolicyScope
    description: str
    denial_code: str
    safe_message: str
    required_entitlement: str | None = None
    blocking_limit_key: str | None = None
    compatibility_baseline: bool = True
    label: str | None = None
    group_key: str | None = None
    group_label: str | None = None
    group_order: int | None = None
    action_order: int | None = None
    customizable: bool = False


@dataclass(frozen=True, slots=True)
class RoleDefinition:
    """An organization role and its project actions. Grant-only roles apply
    only inside the separately validated project grant's visibility scope."""

    key: str
    scope: PolicyScope
    label: str
    description: str
    rank: int
    assignment_rule: AssignmentRule
    action_keys: frozenset[str]
    project_action_keys: frozenset[str] = frozenset()


@dataclass(frozen=True, slots=True)
class EntitlementDefinition:
    key: str
    description: str


@dataclass(frozen=True, slots=True)
class PlanLimit:
    key: str
    value: int | None
    enforcement: LimitEnforcement
    unit: str


@dataclass(frozen=True, slots=True)
class PlanDefinition:
    key: str
    label: str
    entitlement_keys: frozenset[str]
    limits: tuple[PlanLimit, ...]


@dataclass(frozen=True, slots=True)
class PolicyRegistry:
    version: str
    actions: Mapping[str, ActionDefinition]
    roles: Mapping[str, RoleDefinition]
    entitlements: Mapping[str, EntitlementDefinition]
    plans: Mapping[str, PlanDefinition]

    def action(self, key: str) -> ActionDefinition:
        try:
            return self.actions[key]
        except KeyError as error:
            raise PolicyConfigurationError(f"Unknown policy action key: {key}") from error

    def role(self, key: str) -> RoleDefinition:
        try:
            return self.roles[key]
        except KeyError as error:
            raise PolicyConfigurationError(f"Unknown policy role key: {key}") from error

    def plan(self, key: str) -> PlanDefinition:
        try:
            return self.plans[key]
        except KeyError as error:
            raise PolicyConfigurationError(f"Unknown policy plan key: {key}") from error

    def roles_for_scope(self, scope: PolicyScope) -> tuple[RoleDefinition, ...]:
        return tuple(
            sorted(
                (role for role in self.roles.values() if role.scope is scope),
                key=lambda role: (-role.rank, role.key),
            )
        )

    def validate_assignment_keys(
        self,
        *,
        org_role_keys: Iterable[str] = (),
        plan_keys: Iterable[str] = (),
    ) -> None:
        for key in set(org_role_keys):
            role = self.roles.get(key)
            if role is None or role.scope is not PolicyScope.ORGANIZATION:
                raise PolicyConfigurationError(f"Unknown stored organization role key: {key}")
            if role.assignment_rule is AssignmentRule.GRANT_ONLY:
                raise PolicyConfigurationError(f"Grant-only role cannot be stored as organization membership: {key}")
        for key in set(plan_keys):
            if key not in self.plans:
                raise PolicyConfigurationError(f"Unknown stored plan key: {key}")


def _immutable_index(
    label: str,
    definitions: Sequence[object],
) -> Mapping[str, object]:
    indexed: dict[str, object] = {}
    for definition in definitions:
        key = getattr(definition, "key", None)
        if not isinstance(key, str) or not key:
            raise PolicyConfigurationError(f"{label} definitions require a key")
        if key in indexed:
            raise PolicyConfigurationError(f"Duplicate {label} key: {key}")
        indexed[key] = definition
    return MappingProxyType(indexed)


def create_policy_registry(
    *,
    version: str,
    actions: Sequence[ActionDefinition],
    roles: Sequence[RoleDefinition],
    entitlements: Sequence[EntitlementDefinition],
    plans: Sequence[PlanDefinition],
) -> PolicyRegistry:
    if not version:
        raise PolicyConfigurationError("The policy registry requires a version")

    action_index = _immutable_index("action", actions)
    role_index = _immutable_index("role", roles)
    entitlement_index = _immutable_index("entitlement", entitlements)
    plan_index = _immutable_index("plan", plans)

    for role in roles:
        if role.rank < 0:
            raise PolicyConfigurationError(f"Role {role.key} has a negative rank")
        if role.scope is not PolicyScope.ORGANIZATION:
            raise PolicyConfigurationError(
                f"Role {role.key} must be an organization role; project roles do not exist"
            )
        for label, keys, scope in (
            ("action", role.action_keys, PolicyScope.ORGANIZATION),
            ("project action", role.project_action_keys, PolicyScope.PROJECT),
        ):
            for action_key in keys:
                action = action_index.get(action_key)
                if not isinstance(action, ActionDefinition):
                    raise PolicyConfigurationError(
                        f"Role {role.key} references unknown {label}: {action_key}"
                    )
                if action.scope is not scope:
                    raise PolicyConfigurationError(
                        f"Role {role.key} references cross-scope {label}: {action_key}"
                    )

    for plan in plans:
        unknown = plan.entitlement_keys.difference(entitlement_index)
        if unknown:
            raise PolicyConfigurationError(
                f"Plan {plan.key} references unknown entitlement: {sorted(unknown)[0]}"
            )
        limit_keys = [limit.key for limit in plan.limits]
        if len(limit_keys) != len(set(limit_keys)):
            raise PolicyConfigurationError(f"Plan {plan.key} has duplicate limit keys")
        if any(limit.value is not None and limit.value < 0 for limit in plan.limits):
            raise PolicyConfigurationError(f"Plan {plan.key} has a negative limit")

    for action in actions:
        if action.required_entitlement and action.required_entitlement not in entitlement_index:
            raise PolicyConfigurationError(
                f"Action {action.key} references unknown entitlement: {action.required_entitlement}"
            )
        if action.blocking_limit_key and any(
            action.blocking_limit_key not in {limit.key for limit in plan.limits}
            for plan in plans
        ):
            raise PolicyConfigurationError(
                f"Action {action.key} references an incomplete plan limit: "
                f"{action.blocking_limit_key}"
            )
        if action.customizable:
            if action.scope is not PolicyScope.PROJECT:
                raise PolicyConfigurationError(
                    f"Customizable action {action.key} must be project-scoped"
                )
            presentation = (
                action.label,
                action.group_key,
                action.group_label,
                action.group_order,
                action.action_order,
            )
            if any(value is None or value == "" for value in presentation):
                raise PolicyConfigurationError(
                    f"Customizable action {action.key} requires grant presentation metadata"
                )
            if action.group_order is not None and action.group_order < 0:
                raise PolicyConfigurationError(
                    f"Customizable action {action.key} has a negative group order"
                )
            if action.action_order is not None and action.action_order < 0:
                raise PolicyConfigurationError(
                    f"Customizable action {action.key} has a negative action order"
                )

    return PolicyRegistry(
        version=version,
        actions=action_index,  # type: ignore[arg-type]
        roles=role_index,  # type: ignore[arg-type]
        entitlements=entitlement_index,  # type: ignore[arg-type]
        plans=plan_index,  # type: ignore[arg-type]
    )


def extend_registry_with_role(
    registry: PolicyRegistry,
    role: RoleDefinition,
) -> PolicyRegistry:
    """Build a validated test/future registry without changing database schema."""

    return create_policy_registry(
        version=f"{registry.version}+{role.key}",
        actions=tuple(registry.actions.values()),
        roles=(*registry.roles.values(), role),
        entitlements=tuple(registry.entitlements.values()),
        plans=tuple(registry.plans.values()),
    )


def _action(
    key: str,
    scope: PolicyScope,
    description: str,
    *,
    required_entitlement: str | None = None,
    blocking_limit_key: str | None = None,
    compatibility_baseline: bool = True,
    label: str | None = None,
    group_key: str | None = None,
    group_label: str | None = None,
    group_order: int | None = None,
    action_order: int | None = None,
    customizable: bool = False,
) -> ActionDefinition:
    return ActionDefinition(
        key=key,
        scope=scope,
        description=description,
        denial_code=f"{key.upper().replace('.', '_')}_FORBIDDEN",
        safe_message=(
            "You do not have permission to perform that organization action."
            if scope is PolicyScope.ORGANIZATION
            else "You do not have permission to perform that project action."
        ),
        required_entitlement=required_entitlement,
        blocking_limit_key=blocking_limit_key,
        compatibility_baseline=compatibility_baseline,
        label=label,
        group_key=group_key,
        group_label=group_label,
        group_order=group_order,
        action_order=action_order,
        customizable=customizable,
    )


def _project_action(
    key: str,
    description: str,
    *,
    label: str,
    group_key: str,
    group_label: str,
    group_order: int,
    action_order: int,
    required_entitlement: str | None = None,
    blocking_limit_key: str | None = None,
    compatibility_baseline: bool = True,
    customizable: bool = True,
) -> ActionDefinition:
    return _action(
        key,
        PolicyScope.PROJECT,
        description,
        label=label,
        group_key=group_key,
        group_label=group_label,
        group_order=group_order,
        action_order=action_order,
        customizable=customizable,
        required_entitlement=required_entitlement,
        blocking_limit_key=blocking_limit_key,
        compatibility_baseline=compatibility_baseline,
    )


ORG_ACTIONS = (
    _action("quick_review.use", PolicyScope.ORGANIZATION, "Create and use private Quick Reviews."),
    _action("org.read", PolicyScope.ORGANIZATION, "Read organization metadata."),
    _action("org.members.read", PolicyScope.ORGANIZATION, "Read organization membership."),
    _action("org.members.invite", PolicyScope.ORGANIZATION, "Invite people to the organization."),
    _action("org.members.remove", PolicyScope.ORGANIZATION, "Remove people from the organization."),
    _action("org.members.manage", PolicyScope.ORGANIZATION, "Change lower-ranked organization members' roles."),
    _action("org.audit.read", PolicyScope.ORGANIZATION, "Read the organization's security audit history."),
    _action(
        "project.create",
        PolicyScope.ORGANIZATION,
        "Create projects in the organization.",
        blocking_limit_key="projects.active",
    ),
    _action("projects.manage", PolicyScope.ORGANIZATION, "Administer organization projects."),
    _action("org.ownership.transfer", PolicyScope.ORGANIZATION, "Transfer organization ownership."),
    _action("org.api_keys.create", PolicyScope.ORGANIZATION, "Create, list and revoke your own API keys."),
    _action("org.api_keys.manage", PolicyScope.ORGANIZATION, "See and revoke every member's API keys."),
)

PROJECT_ACTIONS = (
    _project_action(
        "project.read",
        "Read project metadata.",
        label="View the project",
        group_key="project_access",
        group_label="Project Access",
        group_order=10,
        action_order=10,
    ),
    _project_action(
        "project.update",
        "Update project metadata.",
        label="Edit project details",
        group_key="project_access",
        group_label="Project Access",
        group_order=10,
        action_order=20,
    ),
    _project_action(
        "project.delete",
        "Delete a project.",
        label="Delete the project",
        group_key="project_access",
        group_label="Project Access",
        group_order=10,
        action_order=30,
    ),
    _project_action(
        "project.members.read",
        "Read project membership.",
        label="See who has access",
        group_key="project_access",
        group_label="Project Access",
        group_order=10,
        action_order=40,
    ),
    _project_action(
        "project.members.manage",
        "Manage project membership.",
        label="Manage people and access",
        group_key="project_access",
        group_label="Project Access",
        group_order=10,
        action_order=50,
    ),
    _project_action(
        "files.read",
        "Read project files and artifacts.",
        label="View files",
        group_key="files_and_parts",
        group_label="Files and Part Definitions",
        group_order=20,
        action_order=10,
    ),
    _project_action(
        "files.write",
        "Write project files and artifacts.",
        label="Upload and update files",
        group_key="files_and_parts",
        group_label="Files and Part Definitions",
        group_order=20,
        action_order=20,
    ),
    _project_action(
        "files.delete",
        "Delete project files and artifacts.",
        label="Delete files",
        group_key="files_and_parts",
        group_label="Files and Part Definitions",
        group_order=20,
        action_order=30,
    ),
    _project_action(
        "part.create",
        "Create a Part or an Assembly in the project tree.",
        label="Create Parts and Assemblies",
        group_key="product_structure",
        group_label="Product Structure",
        group_order=30,
        action_order=10,
    ),
    _project_action(
        "part.edit_members",
        "Rename a Part definition or add, replace, and remove its files.",
        label="Edit Part definition and files",
        group_key="files_and_parts",
        group_label="Files and Part Definitions",
        group_order=20,
        action_order=40,
    ),
    _project_action(
        "part.move",
        "Move a Part or Assembly to a different Assembly.",
        label="Move placements between Assemblies",
        group_key="product_structure",
        group_label="Product Structure",
        group_order=30,
        action_order=30,
    ),
    _project_action(
        "part.place",
        "Place or duplicate an existing definition in an Assembly.",
        label="Place Parts in Assemblies",
        group_key="product_structure",
        group_label="Product Structure",
        group_order=30,
        action_order=20,
    ),
    _project_action(
        "part.edit_usage",
        "Pin a place to one released revision of its node, or let it follow the latest.",
        label="Use revision",
        group_key="product_structure",
        group_label="Product Structure",
        group_order=30,
        action_order=40,
    ),
    _project_action(
        "part.remove",
        "Remove a node from one place; at its last place the node goes, with each child"
        " placed nowhere else.",
        label="Remove a placement",
        group_key="product_structure",
        group_label="Product Structure",
        group_order=30,
        action_order=50,
    ),
    _project_action(
        "part.archive",
        "Archive an unused Part or Assembly definition.",
        label="Archive unused Parts",
        group_key="product_structure",
        group_label="Product Structure",
        group_order=30,
        action_order=60,
    ),
    _project_action(
        "threads.read",
        "Read project collaboration threads.",
        label="Read comments",
        group_key="collaboration",
        group_label="Collaboration and Reviews",
        group_order=50,
        action_order=10,
    ),
    _project_action(
        "threads.comment",
        "Add replies and edit or delete your own comments.",
        label="Comment and reply",
        group_key="collaboration",
        group_label="Collaboration and Reviews",
        group_order=50,
        action_order=15,
    ),
    _project_action(
        "threads.write",
        "Write project collaboration threads.",
        label="Comment and annotate",
        group_key="collaboration",
        group_label="Collaboration and Reviews",
        group_order=50,
        action_order=20,
    ),
    _project_action(
        "reviews.read",
        "Read project reviews.",
        label="View reviews",
        group_key="collaboration",
        group_label="Collaboration and Reviews",
        group_order=50,
        action_order=30,
    ),
    _project_action(
        "reviews.manage",
        "Manage project reviews and decisions.",
        label="Run and manage reviews",
        group_key="collaboration",
        group_label="Collaboration and Reviews",
        group_order=50,
        action_order=50,
    ),
    # R195: any admin shares; the sharer or any admin revokes. The old
    # snapshot-share routes that checked these are deleted; 31-share's routes
    # check them again.
    _project_action(
        "share_links.create",
        "Create an expiring anonymous link to one saved Part revision.",
        label="Create anonymous snapshot links",
        group_key="sharing",
        group_label="Sharing",
        group_order=60,
        action_order=10,
        blocking_limit_key="links.active",
    ),
    _project_action(
        "share_links.manage",
        "Inspect and revoke anonymous snapshot links.",
        label="Manage anonymous snapshot links",
        group_key="sharing",
        group_label="Sharing",
        group_order=60,
        action_order=20,
    ),
    _project_action(
        "project.confidential.create",
        "Create a confidential project.",
        label="Create confidential projects",
        group_key="advanced_access",
        group_label="Advanced Access",
        group_order=70,
        action_order=10,
        required_entitlement="confidential_projects",
        compatibility_baseline=False,
        customizable=False,
    ),
)

BASELINE_PROJECT_ACTION_KEYS = frozenset(
    action.key for action in PROJECT_ACTIONS if action.compatibility_baseline
)

# Preset roles are the single authority for capabilities. Existing Admins
# remain Admins; Guest is derived from finite, accepted project grants and
# must never be inserted into org_members.
ADMIN_PROJECT_ACTION_KEYS = BASELINE_PROJECT_ACTION_KEYS | {"project.confidential.create"}
ADMIN_ORG_ACTION_KEYS = frozenset(
    {
        "org.read",
        "org.members.read",
        "org.api_keys.create",
        "project.create",
        "projects.manage",
        "quick_review.use",
        "org.members.invite",
        "org.members.remove",
        "org.members.manage",
        "org.audit.read",
    }
)
OWNER_ONLY_ORG_ACTION_KEYS = frozenset(
    {
        "org.ownership.transfer",
        "org.api_keys.manage",
    }
)
USER_ORG_ACTION_KEYS = frozenset({"org.read", "org.members.read", "quick_review.use"})
USER_PROJECT_ACTION_KEYS = frozenset({
    "project.read", "project.members.read", "files.read", "files.write", "files.delete",
    "part.create", "part.edit_members", "part.move", "part.place", "part.edit_usage",
    "part.remove", "part.archive", "threads.read", "threads.comment", "threads.write", "reviews.read",
})

# Presets extend the grant-only Guest role in one accepted project; they are
# not organization roles and never widen the baseline View permissions.
GUEST_COMMENT_PRESET_ACTION_KEYS = frozenset({"threads.comment"})

ROLE_DEFINITIONS = (
    RoleDefinition(
        "org.owner",
        PolicyScope.ORGANIZATION,
        "Owner",
        "The organization's sole owner. Manages Admins and transfers ownership.",
        30,
        AssignmentRule.OWNERSHIP_TRANSFER_ONLY,
        ADMIN_ORG_ACTION_KEYS | OWNER_ONLY_ORG_ACTION_KEYS,
        ADMIN_PROJECT_ACTION_KEYS,
    ),
    RoleDefinition(
        "org.admin",
        PolicyScope.ORGANIZATION,
        "Admin",
        "Manages projects and invites and manages Users and project Guests.",
        20,
        AssignmentRule.STANDARD,
        ADMIN_ORG_ACTION_KEYS,
        ADMIN_PROJECT_ACTION_KEYS,
    ),
    RoleDefinition(
        "org.user",
        PolicyScope.ORGANIZATION,
        "User",
        "Works on project content and participates in reviews without administrative access.",
        10,
        AssignmentRule.STANDARD,
        USER_ORG_ACTION_KEYS,
        USER_PROJECT_ACTION_KEYS,
    ),
    RoleDefinition(
        "org.guest",
        PolicyScope.ORGANIZATION,
        "Guest",
        "Views accepted projects and comments when an active project grant permits it.",
        0,
        AssignmentRule.GRANT_ONLY,
        frozenset({"org.read"}),
        frozenset({"project.read", "project.members.read", "files.read", "threads.read", "reviews.read"}),
    ),
)

ENTITLEMENTS = (
    EntitlementDefinition("trust_baseline", "Audit capture, export, and support approval."),
    EntitlementDefinition("preset_roles", "Standard organization and project role presets."),
    EntitlementDefinition("advanced_link_restrictions", "Additional link visibility restrictions."),
    EntitlementDefinition("guest_access_log", "Guest link open history."),
    EntitlementDefinition("version_control_full", "Full version-control feature set."),
    EntitlementDefinition("edt_full_history", "Unbounded visible EDT history."),
    EntitlementDefinition("group_links", "Password or confirmation-code group links."),
    EntitlementDefinition("download_format_control", "External download-format controls."),
    EntitlementDefinition("confidential_projects", "Create confidential projects."),
    EntitlementDefinition("full_guest_access_log", "Per-file guest access log and export."),
    EntitlementDefinition("per_link_edt", "Per-link EDT audit trail."),
    EntitlementDefinition("priority_support", "Priority support queue."),
)

CORE_ENTITLEMENTS = frozenset(
    {"trust_baseline", "preset_roles"}
)
PRO_ENTITLEMENTS = CORE_ENTITLEMENTS | frozenset(
    {
        "advanced_link_restrictions",
        "guest_access_log",
        "version_control_full",
        "edt_full_history",
    }
)
MAX_ENTITLEMENTS = PRO_ENTITLEMENTS | frozenset(
    {
        "group_links",
        "download_format_control",
        "confidential_projects",
        "full_guest_access_log",
        "per_link_edt",
        "priority_support",
    }
)

PLAN_DEFINITIONS = (
    PlanDefinition(
        "plan.core",
        "Core",
        CORE_ENTITLEMENTS,
        (
            PlanLimit("seats.active", 2, LimitEnforcement.BLOCKING, "seats"),
            PlanLimit("projects.active", 5, LimitEnforcement.BLOCKING, "projects"),
            PlanLimit("storage.gb", 10, LimitEnforcement.WARNING_ONLY, "GB"),
            PlanLimit("links.active", 10, LimitEnforcement.BLOCKING, "links"),
            PlanLimit("link.expiry_days", 7, LimitEnforcement.BLOCKING, "days"),
            PlanLimit("edt.history_days", 30, LimitEnforcement.VISIBILITY_ONLY, "days"),
            PlanLimit("version.restore_count", 10, LimitEnforcement.BLOCKING, "versions"),
            PlanLimit("parts.locked", 10, LimitEnforcement.BLOCKING, "parts"),
            PlanLimit("ai.assists_per_org", 5, LimitEnforcement.METERED, "assists/month"),
        ),
    ),
    PlanDefinition(
        "plan.pro",
        "Pro",
        PRO_ENTITLEMENTS,
        (
            PlanLimit("seats.active", None, LimitEnforcement.BLOCKING, "seats"),
            PlanLimit("projects.active", 15, LimitEnforcement.BLOCKING, "projects"),
            PlanLimit("storage.gb", 50, LimitEnforcement.WARNING_ONLY, "GB"),
            PlanLimit("links.active", None, LimitEnforcement.BLOCKING, "links"),
            PlanLimit("link.expiry_days", 30, LimitEnforcement.BLOCKING, "days"),
            PlanLimit("edt.history_days", None, LimitEnforcement.VISIBILITY_ONLY, "days"),
            PlanLimit("ai.assists_per_seat", 50, LimitEnforcement.METERED, "assists/month"),
        ),
    ),
    PlanDefinition(
        "plan.max",
        "Max",
        MAX_ENTITLEMENTS,
        (
            PlanLimit("seats.active", None, LimitEnforcement.BLOCKING, "seats"),
            PlanLimit("projects.active", None, LimitEnforcement.BLOCKING, "projects"),
            PlanLimit("storage.gb", 125, LimitEnforcement.WARNING_ONLY, "GB"),
            PlanLimit("links.active", None, LimitEnforcement.BLOCKING, "links"),
            PlanLimit("link.expiry_days", None, LimitEnforcement.BLOCKING, "days"),
            PlanLimit("edt.history_days", None, LimitEnforcement.VISIBILITY_ONLY, "days"),
            PlanLimit("ai.assists_per_org", 500, LimitEnforcement.METERED, "assists/month"),
        ),
    ),
)

DEFAULT_POLICY_REGISTRY = create_policy_registry(
    version="2026-10-26.v16",
    actions=(*ORG_ACTIONS, *PROJECT_ACTIONS),
    roles=ROLE_DEFINITIONS,
    entitlements=ENTITLEMENTS,
    plans=PLAN_DEFINITIONS,
)
