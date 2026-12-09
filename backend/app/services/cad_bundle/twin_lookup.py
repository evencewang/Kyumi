"""The twin lookup at enqueue (reuse-identical-cad-bundles, design Decision 1; plan S2.5).

In the requester's tenant context, one indexed query finds ready bundles of other file versions of the same
organisation with the same verified `content_hash`, whose converter source digest is that hash and which have a
thumbnail (plan §13, D63: a copy must show the picture a fresh build would render). Python then keeps the first,
newest first, that is on the current basis, whose objects have a stored bundle's shape and whose file the
requester may read (`files.read`, the evaluation the bundle read runs). The winner becomes the job's
`input_manifest.reuse` hint. FastAPI owns the policy; the database only filters by tenant (RLS) and hash.
"""

from __future__ import annotations

import json
import posixpath
from collections.abc import Mapping
from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import InteractiveUserPrincipal
from app.authorization.transaction import TransactionPolicyAuthorizer
from app.repositories.files import FileRepository
from app.repositories.guest_node_scope import guest_scope
from app.services.guest_content_scope import require_guest_file_version, scope_file_version_policy
from app.services.cad_bundle import identity, reuse

# At most this many candidates are evaluated per enqueue (one policy evaluation each, at most).
CANDIDATES = 5

# `twin.content_hash is not null` repeats the predicate of kyumi-app's partial index
# `file_versions_org_content_hash_idx (org_id, content_hash) where content_hash is not null` (row 11a), so the
# planner can prove the index applies.
_FIND_TWINS = text(
    """
    select twin.id as file_version_id, twin.file_id,
           bundle.bundle_digest, bundle.digest_inputs, bundle.counts, bundle.kernel,
           bundle.display_path, bundle.display_bytes, bundle.retained_path, bundle.retained_bytes,
           bundle.thumbnail_path, bundle.thumbnail_bytes,
           bundle.source_units, bundle.author_system, bundle.converter_version
    from public.file_versions as mine
    join public.file_versions as twin
      on twin.org_id = mine.org_id and twin.content_hash = mine.content_hash
     and twin.content_hash is not null and twin.id <> mine.id
    join public.cad_bundles as bundle
      on bundle.org_id = twin.org_id and bundle.file_version_id = twin.id
    where mine.id = cast(:file_version_id as uuid) and mine.org_id = cast(:org_id as uuid)
      and mine.content_hash is not null
      and bundle.status = 'ready' and bundle.bundle_digest is not null
      and bundle.display_path is not null and bundle.retained_path is not null
      and bundle.thumbnail_path is not null
      and bundle.digest_inputs ->> 'sourceDigest' = mine.content_hash
    order by bundle.completed_at desc nulls last, bundle.id
    limit :candidates
    """
)


async def find_twin(session: AsyncSession, *, organization_id: UUID, file_version_id: UUID,
                    principal: InteractiveUserPrincipal, basis: Mapping[str, Any], files: FileRepository,
                    authorizer: TransactionPolicyAuthorizer) -> reuse.ReuseHint | None:
    """The hint of the newest qualifying twin of this file version, or None. The caller runs it inside a
    savepoint and has checked that reuse is on, the basis is known and the principal acts in this organisation."""
    require_guest_file_version(session, file_version_id)
    scope = guest_scope(session)
    rows = (await session.execute(_FIND_TWINS, {
        "file_version_id": str(file_version_id), "org_id": str(organization_id), "candidates": CANDIDATES,
    })).mappings().all()
    for row in rows:
        if scope is not None and UUID(str(row["file_version_id"])) not in scope.file_version_ids:
            continue
        inputs = _json_value(row["digest_inputs"])
        if not identity.contract_current(inputs, basis) or identity.is_stale(inputs, basis):
            continue
        try:
            hint = reuse.parse_hint(_hint_value(row, inputs), organization_id=organization_id,
                                    file_version_id=file_version_id)
        except reuse.ReuseFallback:
            continue
        policy = await files.load_file_policy(session, principal, UUID(str(row["file_id"])), "files.read")
        policy = scope_file_version_policy(session, policy, UUID(str(row["file_version_id"])))
        if (await authorizer.evaluate_in_transaction(session, policy.request)).allowed:
            return hint
    return None


def _hint_value(row: Mapping[str, Any], inputs: Any) -> dict[str, Any]:
    counts = _json_value(row["counts"])
    objects = {
        name: {"path": row[f"{column}_path"], "bytes": row[f"{column}_bytes"]}
        for name, column in zip(reuse.REUSE_OBJECTS, ("display", "retained", "thumbnail"), strict=True)
    }
    # per-definition-work-units (design Decision 19) and deliver-cad-deviation-sidecar (design Decision 4): the twin's
    # sidecars sit beside its display file and are named only when their length is recorded, so a reused prefix holds
    # what the twin's holds.
    for name, key in (("definitions.json", "definitionsBytes"), ("deviation.json", "deviationBytes")):
        sidecar = counts.get(key) if isinstance(counts, Mapping) else None
        if sidecar is not None and isinstance(row["display_path"], str):
            objects[name] = {"path": f"{posixpath.dirname(row['display_path'])}/{name}", "bytes": sidecar}
    return {
        "twin": row["bundle_digest"],
        "file_version_id": str(row["file_version_id"]),
        "objects": objects,
        "record": {
            "digest_inputs": inputs,
            "counts": counts,
            "kernel": _json_value(row["kernel"]),
            "source_units": row["source_units"],
            "author_system": row["author_system"],
            "converter_version": row["converter_version"],
        },
    }


def _json_value(value: Any) -> Any:
    if isinstance(value, str):
        try:
            return json.loads(value)
        except ValueError:
            return None
    return value
