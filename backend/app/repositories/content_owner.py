"""Load the current Project or private Quick Review owner for shared content."""
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import InteractiveUserPrincipal
from app.authorization.engine import PolicyRequest, QuickReviewFacts, ResourceFacts, ResourceKind
from app.models.quick_review import QuickReviewItem
from app.repositories.organization_project import LoadedProjectPolicy, OrganizationProjectRepository


@dataclass(frozen=True, slots=True)
class LoadedContentOwner:
    project_policy: LoadedProjectPolicy
    quick_review_item: QuickReviewItem | None
    request: PolicyRequest


async def load_content_owner(
    session: AsyncSession,
    principal: InteractiveUserPrincipal,
    *,
    project_id: UUID | None,
    quick_review_item_id: UUID | None,
    action_key: str,
    lock: bool = False,
    organization_projects: OrganizationProjectRepository | None = None,
    guest_scope: bool | dict = False,
) -> LoadedContentOwner:
    repository = organization_projects or OrganizationProjectRepository()
    if quick_review_item_id is None:
        policy = await repository.load_project_policy(
            session, principal, project_id or UUID(int=0), action_key, lock=lock, guest_scope=guest_scope,
        )
        return LoadedContentOwner(policy, None, policy.request)

    organization_id = principal.requested_org_id
    if organization_id is None:
        raise ValueError("An active organization is required for content policy.")
    statement = select(QuickReviewItem).where(
        QuickReviewItem.org_id == organization_id,
        QuickReviewItem.id == quick_review_item_id,
    )
    if lock:
        statement = statement.with_for_update().execution_options(populate_existing=True)
    item = (await session.execute(statement)).scalar_one_or_none()
    org_policy = await repository.load_organization_policy(
        session, principal, organization_id, "quick_review.use", lock=lock,
    )
    request = replace(
        org_policy.request,
        action_key=action_key,
        resource=ResourceFacts(
            organization_id, ResourceKind.FILE, resource_id=quick_review_item_id,
            visible=item is not None and project_id is None,
        ),
        quick_review=QuickReviewFacts(
            item.created_by, item.state, item.expires_at, datetime.now(UTC),
        ) if item is not None else None,
    )
    return LoadedContentOwner(
        LoadedProjectPolicy(None, org_policy.membership, request), item, request,
    )
