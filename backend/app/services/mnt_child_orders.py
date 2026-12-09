"""Backend owner of the shared MNT child order per parent (01f-order).

Bound SQL against one dedicated table, on the #72 child-count preference
pattern, but project-scoped and shared: every reader of the project
(`files.read`, as the Product Structure read) sees the stored orders; only
holders of `part.move` replace or clear one. Each method validates the
project policy BEFORE any read or write. A save checks that every id is a
distinct live usage directly under that parent in this project, then replaces
the whole list (last write wins). Clearing is idempotent. A usage retired or
moved after a save is simply dropped by the reader.
"""

from __future__ import annotations

from uuid import UUID

from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from app.api.contracts import VersionedApiError
from app.auth import InteractiveUserPrincipal
from app.authorization.transaction import TransactionPolicyAuthorizer, require_allowed
from app.core.errors import ApiError
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.unit_of_work import activate_app_request_executor, principal_transaction
from app.repositories.organization_project import OrganizationProjectRepository
from app.schemas.mnt_child_orders import (
    MntChildOrder,
    MntChildOrders,
    SaveMntChildOrderCommand,
)


READ_ACTION = "files.read"
WRITE_ACTION = "part.move"

_SELECT_ORDERS = text(
    """
    select parent_part_id, usage_ids
    from public.mnt_child_orders
    where org_id = :org_id and project_id = :project_id
    order by parent_part_id
    """
)

_SELECT_LIVE_USAGES = text(
    """
    select id
    from public.assembly_usages
    where org_id = :org_id
      and project_id = :project_id
      and parent_assembly_part_id = :parent_part_id
      and retired_at is null
    """
)

_UPSERT_ORDER = text(
    """
    insert into public.mnt_child_orders
      (org_id, project_id, parent_part_id, usage_ids, updated_by, updated_at)
    values
      (:org_id, :project_id, :parent_part_id, cast(:usage_ids as uuid[]), :updated_by, now())
    on conflict (project_id, parent_part_id)
    do update set
      usage_ids = excluded.usage_ids,
      updated_by = excluded.updated_by,
      updated_at = excluded.updated_at
    returning parent_part_id, usage_ids
    """
)

_DELETE_ORDER = text(
    """
    delete from public.mnt_child_orders
    where org_id = :org_id
      and project_id = :project_id
      and parent_part_id = :parent_part_id
    """
)


def _unavailable(action: str) -> VersionedApiError:
    return VersionedApiError(
        503,
        "MNT_CHILD_ORDERS_UNAVAILABLE",
        f"Child orders could not be {action} right now.",
    )


class RepositoryMntChildOrdersService:
    """The project's shared child orders, one per parent definition."""

    def __init__(
        self,
        database: RuntimeDatabase,
        *,
        organization_projects: OrganizationProjectRepository | None = None,
        authorizer: TransactionPolicyAuthorizer | None = None,
    ) -> None:
        self._database = database
        self._organization_projects = (
            organization_projects or OrganizationProjectRepository()
        )
        self._authorizer = authorizer or TransactionPolicyAuthorizer()

    @staticmethod
    def _active_org(principal: InteractiveUserPrincipal) -> UUID:
        if principal.requested_org_id is None:
            raise VersionedApiError(
                404,
                "MNT_CHILD_ORDERS_NOT_FOUND",
                "Child orders are unavailable.",
            )
        return principal.requested_org_id

    async def _authorize(
        self,
        session,
        principal: InteractiveUserPrincipal,
        project_id: UUID,
        action_key: str,
    ) -> None:
        from app.repositories.guest_node_scope import guest_scope
        policy = await self._organization_projects.load_project_policy(
            session, principal, project_id, action_key,
            **({"guest_scope": True} if action_key == READ_ACTION and guest_scope(session) is not None else {}),
        )
        require_allowed(
            await self._authorizer.evaluate_in_transaction(session, policy.request)
        )

    async def list_orders(
        self,
        principal: InteractiveUserPrincipal,
        *,
        project_id: UUID,
    ) -> MntChildOrders:
        """Every stored order in the project, for any project reader."""
        organization_id = self._active_org(principal)
        try:
            async with principal_transaction(self._database, principal) as session:
                await self._authorize(session, principal, project_id, READ_ACTION)
                rows = (
                    await session.execute(
                        _SELECT_ORDERS,
                        {"org_id": str(organization_id), "project_id": str(project_id)},
                    )
                ).all()
                from app.repositories.guest_node_scope import guest_scope
                scope = guest_scope(session)
                if scope is not None:
                    allowed = {}
                    for grant in scope.for_project(project_id).active_grants:
                        occurrences = {item["id"]: item for item in grant.payload["occurrences"]}
                        for item in occurrences.values():
                            if item.get("parent_id") and item.get("occurrence_path"):
                                parent_id = UUID(occurrences[item["parent_id"]]["part_id"])
                                allowed.setdefault(parent_id, set()).add(UUID(item["occurrence_path"][-1]))
                    return MntChildOrders(orders=[MntChildOrder(parent_part_id=row.parent_part_id,
                        usage_ids=[usage_id for usage_id in row.usage_ids if usage_id in allowed[row.parent_part_id]])
                        for row in rows if row.parent_part_id in allowed])
        except (ApiError, VersionedApiError):
            raise
        except (RuntimeDatabaseError, DBAPIError) as error:
            raise _unavailable("loaded") from error
        return MntChildOrders(
            orders=[
                MntChildOrder(parent_part_id=row.parent_part_id, usage_ids=list(row.usage_ids))
                for row in rows
            ]
        )

    async def put_order(
        self,
        principal: InteractiveUserPrincipal,
        *,
        project_id: UUID,
        parent_part_id: UUID,
        command: SaveMntChildOrderCommand,
    ) -> MntChildOrder:
        """Replace the parent's whole order (project editors only)."""
        organization_id = self._active_org(principal)
        usage_ids = list(command.usage_ids)
        if len(set(usage_ids)) != len(usage_ids):
            raise VersionedApiError(
                422,
                "MNT_CHILD_ORDER_INVALID",
                "A child order may name each usage only once.",
            )
        try:
            async with principal_transaction(self._database, principal) as session:
                await self._authorize(session, principal, project_id, WRITE_ACTION)
                live = set(
                    (
                        await session.execute(
                            _SELECT_LIVE_USAGES,
                            {
                                "org_id": str(organization_id),
                                "project_id": str(project_id),
                                "parent_part_id": str(parent_part_id),
                            },
                        )
                    ).scalars()
                )
                if not live:
                    raise VersionedApiError(
                        404,
                        "MNT_CHILD_ORDER_PARENT_NOT_FOUND",
                        "That parent has no child nodes in this project.",
                    )
                if any(usage_id not in live for usage_id in usage_ids):
                    raise VersionedApiError(
                        422,
                        "MNT_CHILD_ORDER_INVALID",
                        "Every id in a child order must be a live child usage of that parent.",
                    )
                await activate_app_request_executor(session)
                row = (
                    await session.execute(
                        _UPSERT_ORDER,
                        {
                            "org_id": str(organization_id),
                            "project_id": str(project_id),
                            "parent_part_id": str(parent_part_id),
                            "usage_ids": usage_ids,
                            "updated_by": str(principal.user_id),
                        },
                    )
                ).one()
        except (ApiError, VersionedApiError):
            raise
        except (RuntimeDatabaseError, DBAPIError) as error:
            raise _unavailable("saved") from error
        return MntChildOrder(parent_part_id=row.parent_part_id, usage_ids=list(row.usage_ids))

    async def delete_order(
        self,
        principal: InteractiveUserPrincipal,
        *,
        project_id: UUID,
        parent_part_id: UUID,
    ) -> None:
        """Back to assembly order (project editors only); idempotent."""
        organization_id = self._active_org(principal)
        try:
            async with principal_transaction(self._database, principal) as session:
                await self._authorize(session, principal, project_id, WRITE_ACTION)
                await activate_app_request_executor(session)
                await session.execute(
                    _DELETE_ORDER,
                    {
                        "org_id": str(organization_id),
                        "project_id": str(project_id),
                        "parent_part_id": str(parent_part_id),
                    },
                )
        except (ApiError, VersionedApiError):
            raise
        except (RuntimeDatabaseError, DBAPIError) as error:
            raise _unavailable("reset") from error
