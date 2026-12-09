"""Backend owner of a person's kept measurements on one file version (cad-lab-port-v2 card 6.3;
D8, 28.4A, R2-8A, R3-9A).

On the pattern of the CAD viewer settings (3.10): bound SQL against one dedicated table, no ORM
model. Both methods resolve the file version and validate `files.read` on its file through the
standard file policy loader BEFORE any read or write (a person keeps measurements on any file they
can open, old and locked revisions included, 20.6B); the row is always the caller's own
(org, user, file version). The absent row reads an empty list without inserting; the save is an
idempotent upsert of the whole list.

The exact-digest stamp and the carry-forward (decouple-cad-bundle-identity, plan S1.3; design
Decisions 4 and 5): the save stamps the list with the exact digest of the bundle it is tagged with,
taken from the file version's bundle row when that row serves the tag, never from the client. The
read answers a list made on an earlier bundle re-tagged to the served bundle when the two exact
digests are equal, and writes nothing; the viewer's next save stores it.
"""
from __future__ import annotations

import json
from collections.abc import Callable, Mapping
from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from app.api.contracts import VersionedApiError
from app.auth import InteractiveUserPrincipal
from app.authorization.transaction import TransactionPolicyAuthorizer, require_allowed
from app.core.constants import ErrorCode
from app.core.errors import ApiError
from app.core.observability import OperationalLogger
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.unit_of_work import activate_app_request_executor, principal_transaction
from app.repositories.files import FileRepository
from app.repositories.organization_project import OrganizationProjectRepository
from app.schemas.cad_kept_measurements import CadKeptMeasurements, CadKeptMeasurementsSave
from app.services.cad_bundle import identity
from app.services.cad_bundle_runtime import served_bundle_digests
from app.services.processing_runtime import _RESOLVE_SOURCE
from app.services.guest_content_scope import require_guest_file_version, scope_file_version_policy

logger = OperationalLogger(__name__)

_SELECT = text(
    """
    select bundle_id, measurements, updated_at, exact_digest
    from public.cad_kept_measurements
    where org_id = :org_id and user_id = :user_id and file_version_id = :file_version_id
    """
)
# The stamp, applied in this one statement (design Decision 4, deviation 8): `:stamp` is the served bundle's
# exact digest when the list is tagged with the served bundle, else null. On a re-save tagged with a bundle that
# is no longer served, the digest already stored with the person's list is kept when that list carries the same
# tag: it is the server's own earlier stamp of that bundle, never a client value.
_SAVE = text(
    """
    insert into public.cad_kept_measurements (org_id, user_id, file_version_id, bundle_id, measurements, exact_digest)
    values (:org_id, :user_id, :file_version_id, :bundle_id, cast(:measurements as jsonb), :stamp)
    on conflict (org_id, user_id, file_version_id)
    do update set bundle_id = excluded.bundle_id,
                  measurements = excluded.measurements,
                  exact_digest = case
                    when cast(:tag_is_served as boolean) then excluded.exact_digest
                    when public.cad_kept_measurements.bundle_id = excluded.bundle_id
                      then public.cad_kept_measurements.exact_digest
                    else null
                  end,
                  updated_at = now()
    returning bundle_id, measurements, updated_at, exact_digest
    """
)


def retag(value: Any, old: str, new: str) -> Any:
    """`value` with every string equal to `old`, at any depth (object values and array items), replaced by `new`;
    object keys and every other value are kept (design Decision 5). In the converter's records `generation` is the
    bundle id, so this moves each record's `bundleId` and `generation` and every entity or frame reference's
    `generation` to the served bundle. A 64-hex bundle id collides with no other content, and a string that only
    contains it (a note) is never changed."""
    if isinstance(value, str):
        return new if value == old else value
    if isinstance(value, list):
        return [retag(item, old, new) for item in value]
    if isinstance(value, dict):
        return {key: retag(item, old, new) for key, item in value.items()}
    return value


class RepositoryCadKeptMeasurementsService:
    """The caller's own kept measurements, per file version."""

    def __init__(
        self,
        database: RuntimeDatabase,
        *,
        organization_projects: OrganizationProjectRepository | None = None,
        files: FileRepository | None = None,
        authorizer: TransactionPolicyAuthorizer | None = None,
        basis_provider: Callable[[], Mapping[str, Any]] = identity.current_basis,
    ) -> None:
        self._database = database
        self._organization_projects = organization_projects or OrganizationProjectRepository()
        self._files = files or FileRepository(self._organization_projects)
        self._authorizer = authorizer or TransactionPolicyAuthorizer()
        self._basis_provider = basis_provider

    @staticmethod
    def _active_org(principal: InteractiveUserPrincipal) -> UUID:
        if principal.requested_org_id is None:
            raise ApiError(404, ErrorCode.PERMISSION_DENIED, "Kept measurements are unavailable.")
        return principal.requested_org_id

    async def _authorize_file_read(self, session, principal: InteractiveUserPrincipal, organization_id: UUID,
                                   file_version_id: UUID) -> None:
        """The version's file, readable by the caller in the active organization; 404 otherwise."""
        require_guest_file_version(session, file_version_id)
        row = (await session.execute(_RESOLVE_SOURCE, {"file_version_id": str(file_version_id)})).mappings().one_or_none()
        if row is None or UUID(str(row["org_id"])) != organization_id:
            raise VersionedApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.")
        policy = await self._files.load_file_policy(session, principal, UUID(str(row["file_id"])), "files.read")
        policy = scope_file_version_policy(session, policy, file_version_id)
        require_allowed(await self._authorizer.evaluate_in_transaction(session, policy.request))

    async def get(self, principal: InteractiveUserPrincipal, file_version_id: UUID) -> CadKeptMeasurements:
        """The caller's list on the file version; an absent row answers an empty list without inserting. A list
        made on an earlier bundle whose exact digest the served bundle shares is answered re-tagged to it."""
        organization_id = self._active_org(principal)
        served: tuple[str | None, str | None] = (None, None)
        try:
            async with principal_transaction(self._database, principal) as session:
                await self._authorize_file_read(session, principal, organization_id, file_version_id)
                row = (await session.execute(_SELECT, self._key(organization_id, principal, file_version_id))).one_or_none()
                if row is not None:
                    served = await served_bundle_digests(session, file_version_id, basis=self._basis_provider())
        except (ApiError, VersionedApiError):
            raise
        except (RuntimeDatabaseError, DBAPIError) as error:
            raise ApiError(503, ErrorCode.PERSISTENCE_FAILED, "Kept measurements could not be loaded right now.") from error
        if row is None:
            return CadKeptMeasurements(fileVersionId=str(file_version_id))
        return self._carry_forward(organization_id, file_version_id, self._answer(file_version_id, row), *served)

    async def save(self, principal: InteractiveUserPrincipal, file_version_id: UUID, *,
                   command: CadKeptMeasurementsSave) -> CadKeptMeasurements:
        """Save the whole list, tagged with its conversion, over the caller's previous one, stamped with the
        exact digest of the bundle it is tagged with (design Decision 4). Never refused for a bundle that is no
        longer served."""
        organization_id = self._active_org(principal)
        try:
            async with principal_transaction(self._database, principal) as session:
                await self._authorize_file_read(session, principal, organization_id, file_version_id)
                served_bundle, served_digest = await served_bundle_digests(
                    session, file_version_id, basis=self._basis_provider())
                tag_is_served = command.bundleId == served_bundle
                await activate_app_request_executor(session)
                row = (await session.execute(_SAVE, {
                    **self._key(organization_id, principal, file_version_id),
                    "bundle_id": command.bundleId,
                    "measurements": json.dumps(command.measurements, separators=(",", ":"), allow_nan=False),
                    "stamp": served_digest if tag_is_served else None,
                    "tag_is_served": tag_is_served,
                })).one()
        except (ApiError, VersionedApiError):
            raise
        except (RuntimeDatabaseError, DBAPIError) as error:
            raise ApiError(503, ErrorCode.PERSISTENCE_FAILED, "Kept measurements could not be saved right now.") from error
        return self._answer(file_version_id, row)

    @staticmethod
    def _key(organization_id: UUID, principal: InteractiveUserPrincipal, file_version_id: UUID) -> dict[str, str]:
        return {"org_id": str(organization_id), "user_id": str(principal.user_id), "file_version_id": str(file_version_id)}

    @staticmethod
    def _answer(file_version_id: UUID, row) -> CadKeptMeasurements:
        measurements = row[1]
        if isinstance(measurements, str):
            measurements = json.loads(measurements)
        return CadKeptMeasurements(fileVersionId=str(file_version_id), bundleId=row[0],
                                   measurements=list(measurements) if isinstance(measurements, list) else [],
                                   updatedAt=row[2], exactDigest=row[3])

    @staticmethod
    def _carry_forward(organization_id: UUID, file_version_id: UUID, saved: CadKeptMeasurements,
                       served_bundle: str | None, served_digest: str | None) -> CadKeptMeasurements:
        """Design Decision 5: a list made on another bundle than the served one is answered re-tagged to the
        served bundle when its stamp equals the served bundle's exact digest, else as saved (the viewer then
        clears it as before). Each such read logs its outcome with a reason (plan §9 S1.3)."""
        tag = saved.bundleId
        if tag is None or tag == served_bundle:
            return saved
        fields = {"organization_id": str(organization_id), "file_version_id": str(file_version_id),
                  "bundle_id": tag, "served_bundle_id": served_bundle, "records": len(saved.measurements)}
        if served_bundle is None:
            reason = "nothing_served"
        elif saved.exactDigest is None:
            reason = "list_unstamped"
        elif served_digest is None:
            reason = "bundle_unstamped"
        elif saved.exactDigest != served_digest:
            reason = "digest_changed"
        else:
            logger.info("Kept measurements carried forward to the served bundle.",
                        event="cad_kept_measurements.carried_forward", **fields)
            return saved.model_copy(update={"bundleId": served_bundle, "carriedForward": True,
                                            "measurements": retag(saved.measurements, tag, served_bundle)})
        logger.info("Kept measurements not carried forward.", event="cad_kept_measurements.not_carried",
                    reason=reason, **fields)
        return saved
