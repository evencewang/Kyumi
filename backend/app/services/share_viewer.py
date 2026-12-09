"""Capability-scoped viewer grants. Never exposes retained geometry/source packs."""
from sqlalchemy import text

from app.schemas.cad_bundle import CadBundleReadV1
from app.services.cad_bundle_runtime import current_basis, decide
from app.services.share_access import resource_lifetime, unavailable, verify_signed_lifetime


async def read_share_bundle(service, command, identity):
    async with service.share_transaction(command.capability, identity, command.visitor_token) as (session, link, access):
        expires_at = getattr(access, "authority_expires_at", None) or link["expires_at"]
        member = (await session.execute(text("""select file_type,source_storage_path
            from public.node_snapshot_share_files where org_id=cast(:org as uuid)
            and share_link_id=cast(:link as uuid) and file_version_id=cast(:file as uuid)"""),
            {"org": str(link["org_id"]), "link": str(link["id"]), "file": str(command.file_version_id)})).mappings().one_or_none()
        if member is None:
            raise unavailable()
        supported = member["file_type"] != "other" and member["source_storage_path"].lower().endswith((".step", ".stp"))
        row = (await session.execute(text("""select *, counts->>'exactDigest' as exact_digest
            from public.cad_bundles where org_id=cast(:org as uuid) and file_version_id=cast(:file as uuid)"""),
            {"org": str(link["org_id"]), "file": str(command.file_version_id)})).mappings().one_or_none() if supported else None
        decision = decide(row, supported=supported, basis=current_basis())
        resource_lifetime(expires_at)
        payload = {"fileVersionId": command.file_version_id, "status": decision.status,
                   "stateVersion": row["revision"] if row else None,
                   "capabilities": {"contractVersion": 1, "operations": []}}
        if decision.links and row:
            payload.update(bundleDigest=row["bundle_digest"], exactDigest=row["exact_digest"],
                units={"length": row["source_units"], "authorSystem": row["author_system"]})
            for kind in ("display", "thumbnail"):
                path = row[f"{kind}_path"]
                if path:
                    seconds, _expires_at = resource_lifetime(expires_at)
                    url = service._storage.create_signed_url("processing-artifacts", path, seconds)
                    verify_signed_lifetime(expires_at, seconds)
                    payload[kind] = {"url": url, "byteLength": row[f"{kind}_bytes"] or 0}
        if decision.error:
            payload["error"] = {"code": "SHARE_PREVIEW_UNAVAILABLE", "message": "The model preview is unavailable."}
        resource_lifetime(expires_at)
        return CadBundleReadV1.model_validate(payload)
