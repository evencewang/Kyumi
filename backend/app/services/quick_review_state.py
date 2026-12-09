from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import InteractiveUserPrincipal
from app.authorization.transaction import TransactionPolicyAuthorizer, require_allowed
from app.repositories.content_owner import load_content_owner


async def touch_quick_review(
    session: AsyncSession, principal: InteractiveUserPrincipal,
    quick_review_item_id: UUID | None,
) -> None:
    """Explicit OPEN or a saved content mutation only; never presentation/polling."""
    if quick_review_item_id is None:
        return
    owner = await load_content_owner(
        session, principal, project_id=None, quick_review_item_id=quick_review_item_id,
        action_key="quick_review.use", lock=True,
    )
    require_allowed(await TransactionPolicyAuthorizer().evaluate_in_transaction(session, owner.request))
    item = owner.quick_review_item
    now = datetime.now(UTC)
    item.last_activity_at = item.updated_at = now
    item.expires_at = now + timedelta(days=30)
    event_operation = uuid4()
    await session.execute(text("""
        select public.append_domain_event(
          p_dedupe_key => :dedupe, p_event_type => 'quick-review.changed.v1',
          p_scope_kind => 'self', p_project_id => null, p_organization_id => null,
          p_subject_user_id => :user_id, p_aggregate_type => 'quick_review',
          p_aggregate_id => :item_id, p_actor_user_id => :user_id,
          p_operation_id => :operation_id, p_occurred_at => :now,
          p_payload => jsonb_build_object('quick_review_item_id', cast(:item_id as uuid)),
          p_tenant_org_id => :org_id
        )
    """), {"dedupe": f"quick-review:{item.id}:{event_operation}", "operation_id": event_operation, "user_id": principal.user_id,
           "item_id": item.id, "now": now, "org_id": item.org_id})
