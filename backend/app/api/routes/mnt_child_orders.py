"""The shared MNT child order per parent (01f-order).

`GET /v1/projects/{project_id}/mnt-child-orders` answers every stored order in
the project for any project reader (`files.read`). `PUT
/v1/projects/{project_id}/mnt-child-orders/{parent_part_id}` replaces one
parent's whole order and `DELETE` clears it ("Reset to assembly order"); both
need `part.move`. Every response is `private, no-store`.
"""

from __future__ import annotations

from functools import lru_cache
from uuid import UUID

from fastapi import APIRouter, Depends, Response

from app.api.dependencies import require_supabase_user
from app.auth import InteractiveUserPrincipal
from app.core.runtime_database import get_runtime_database
from app.schemas.mnt_child_orders import (
    MntChildOrder,
    MntChildOrders,
    SaveMntChildOrderCommand,
)
from app.services.mnt_child_orders import RepositoryMntChildOrdersService


router = APIRouter()


@lru_cache(maxsize=1)
def get_mnt_child_orders_service() -> RepositoryMntChildOrdersService:
    """Local provider until the shared dependency registry is wired."""

    return RepositoryMntChildOrdersService(get_runtime_database())


@router.get(
    "/projects/{project_id}/mnt-child-orders",
    response_model=MntChildOrders,
)
async def list_mnt_child_orders(
    project_id: UUID,
    response: Response,
    user: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: RepositoryMntChildOrdersService = Depends(get_mnt_child_orders_service),
) -> MntChildOrders:
    result = await service.list_orders(user, project_id=project_id)
    response.headers["Cache-Control"] = "private, no-store"
    return result


@router.put(
    "/projects/{project_id}/mnt-child-orders/{parent_part_id}",
    response_model=MntChildOrder,
)
async def put_mnt_child_order(
    project_id: UUID,
    parent_part_id: UUID,
    command: SaveMntChildOrderCommand,
    response: Response,
    user: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: RepositoryMntChildOrdersService = Depends(get_mnt_child_orders_service),
) -> MntChildOrder:
    result = await service.put_order(
        user,
        project_id=project_id,
        parent_part_id=parent_part_id,
        command=command,
    )
    response.headers["Cache-Control"] = "private, no-store"
    return result


@router.delete(
    "/projects/{project_id}/mnt-child-orders/{parent_part_id}",
    status_code=204,
)
async def delete_mnt_child_order(
    project_id: UUID,
    parent_part_id: UUID,
    user: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: RepositoryMntChildOrdersService = Depends(get_mnt_child_orders_service),
) -> Response:
    await service.delete_order(
        user,
        project_id=project_id,
        parent_part_id=parent_part_id,
    )
    return Response(status_code=204, headers={"Cache-Control": "private, no-store"})
