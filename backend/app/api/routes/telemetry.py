"""POST /v1/telemetry/cad-open (long-poll-cad-bundle-read, design Decision 9; A1 approved 2026-10-02).

A log-only route: each accepted CAD open timing summary is one INFO record, event `cad.open_timing`, written
as one JSON message like `/client-errors`. It names no user, organization, project or file, and nothing is
stored. The body is capped at 4 KiB before it is read (`app/main.py`).
"""

from __future__ import annotations

import json
import logging

from fastapi import APIRouter, Depends, Response, status

from app.api.dependencies import require_bootstrap_user
from app.auth import InteractiveUserPrincipal
from app.schemas.telemetry import CadOpenTimingV1


logger = logging.getLogger(__name__)
router = APIRouter(prefix="/telemetry")


@router.post("/cad-open", status_code=status.HTTP_204_NO_CONTENT)
async def report_cad_open_timing(
    summary: CadOpenTimingV1,
    _principal: InteractiveUserPrincipal = Depends(require_bootstrap_user),
) -> Response:
    """One CAD open's timing summary, from a signed-in user: logged, never stored."""
    logger.info(json.dumps({"event": "cad.open_timing", **summary.model_dump(exclude_none=True)},
                           sort_keys=True, separators=(",", ":")))
    return Response(status_code=status.HTTP_204_NO_CONTENT)
