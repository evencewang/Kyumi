"""Guest pin creation; no endpoint can overwrite an existing member pin."""
from fastapi import APIRouter, Depends
from app.api.routes.share_links import get_share_link_service, optional_share_identity, share_headers
from app.schemas.share_pins import SharePinCommand
from app.services.share_access import ShareIdentity
from app.services.share_links import ShareLinkService
from app.services.share_pins import create_share_pin

router = APIRouter(dependencies=[Depends(share_headers)])


@router.post("/public/snapshot-shares/pins")
async def place_share_pin(command: SharePinCommand, identity: ShareIdentity = Depends(optional_share_identity),
    service: ShareLinkService = Depends(get_share_link_service)):
    return await create_share_pin(service, command, identity)
