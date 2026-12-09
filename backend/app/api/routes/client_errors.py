from __future__ import annotations

import json
import logging

from fastapi import APIRouter, Depends, Response, status

from app.api.dependencies import require_bootstrap_user
from app.auth import InteractiveUserPrincipal
from app.schemas.client_errors import ClientErrorCommand


logger = logging.getLogger(__name__)
router = APIRouter()


@router.post("/client-errors", status_code=status.HTTP_204_NO_CONTENT)
async def report_client_error(
    command: ClientErrorCommand,
    principal: InteractiveUserPrincipal = Depends(require_bootstrap_user),
) -> Response:
    logger.error(
        json.dumps(
            {
                "event": "client_runtime_error",
                "incident_id": command.incident_id,
                "kind": command.kind.value,
                "message": command.message,
                "stack": command.stack,
                "component_stack": command.component_stack,
                "route_path": command.route_path,
                "user_id": str(principal.user_id),
            },
            ensure_ascii=False,
            sort_keys=True,
        )
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)
