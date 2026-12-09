"""One transactional adoption of private content into a new Part baseline."""
import hashlib
import json
from datetime import UTC, datetime
from uuid import UUID, uuid4

from sqlalchemy import select, text

from app.api.contracts import VersionedApiError
from app.authorization.transaction import require_allowed
from app.core.config import get_settings
from app.core.unit_of_work import activate_app_request_executor
from app.models.collaboration import Thread
from app.models.files import FileVersion, Node, Part, ProjectFile, ProjectProductRoot
from app.models.quick_review import QuickReviewItem
from app.models.quick_review_assignment import QuickReviewAssignment
from app.repositories.command_receipts import IdempotencyConflict, command_replay, store_receipt
from app.repositories.part_membership import InitialAssemblyUsage, PartMembershipRepositoryError, create_assembly_initial_release, create_definition_baseline
from app.repositories.product_structure_epoch import bump_structure_epoch
from app.repositories.product_structure_lock import lock_project_uploads_and_structure
from app.services.product_structure.types import IDENTITY_TRANSFORM
from app.services.product_structure_events import emit_product_structure_changed
from app.services.product_structure_version import encode_structure_version, matches_structure_version
from app.services.project_access import ProjectAccessService
from app.services.project_bootstrap import _baseline_error
from app.services.quick_review import QuickReviewService


def _not_found():
    return VersionedApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.")


class QuickReviewAssignmentService(QuickReviewService):
    async def _source_authority(self, session, principal, item_id):
        item = (await session.execute(select(QuickReviewItem).where(
            QuickReviewItem.org_id == principal.requested_org_id, QuickReviewItem.id == item_id,
        ).execution_options(populate_existing=True))).scalar_one_or_none()
        if item is None or item.created_by != principal.user_id:
            raise _not_found()
        if item.state != "assigned":
            await self._item(session, principal, item_id)
            return item
        assignment = (await session.execute(select(QuickReviewAssignment).where(
            QuickReviewAssignment.org_id == item.org_id,
            QuickReviewAssignment.quick_review_item_id == item.id,
        ))).scalar_one_or_none()
        if assignment is None:
            raise _not_found()
        policy = await self._files.load_file_policy(session, principal, assignment.file_id, "files.read")
        require_allowed(await self._authorizer.evaluate_in_transaction(session, policy.request))
        return item

    async def _destination(self, session, principal, project_id, *, lock=False):
        if lock:
            # Includes the existing upload/name-reservation serialization, in
            # the same order used by structural file adoption/copy writers.
            await lock_project_uploads_and_structure(session, project_id)
        policy = await self._projects.load_project_policy(session, principal, project_id, "part.create", lock=lock)
        if policy.project is None:
            raise _not_found()
        require_allowed(await self._authorizer.evaluate_in_transaction(session, policy.request))
        if policy.project.status == "archived":
            raise VersionedApiError(409, "PROJECT_ARCHIVED", "Choose an active project.")
        authority_query = select(ProjectProductRoot).where(
            ProjectProductRoot.org_id == principal.requested_org_id,
            ProjectProductRoot.project_id == project_id,
        ).execution_options(populate_existing=True)
        authority = (await session.execute(authority_query.with_for_update() if lock else authority_query)).scalar_one_or_none()
        if authority is None:
            raise _not_found()
        root_query = select(Part).where(Part.org_id == principal.requested_org_id, Part.id == authority.root_part_id)
        root = (await session.execute(root_query.with_for_update() if lock else root_query)).scalar_one_or_none()
        if root is None or root.kind != "assembly":
            raise _not_found()
        history = (await session.execute(select(Node.id).where(
            Node.org_id == principal.requested_org_id, Node.part_id == root.id,
        ).limit(1))).scalar_one_or_none()
        state = "pristine" if root.current_release_id is None and history is None else "initialized"
        for action in ("part.edit_members", "files.write", *(("part.place",) if state == "pristine" else ())):
            permission = await self._projects.load_project_policy(session, principal, project_id, action)
            require_allowed(await self._authorizer.evaluate_in_transaction(session, permission.request))
        return authority, root, state

    def _structure_version(self, principal, project_id, epoch):
        return encode_structure_version(secret=get_settings().event_cursor_secret,
            organization_id=principal.requested_org_id, project_id=project_id,
            principal_user_id=principal.user_id, epoch=epoch)

    async def _readiness(self, session, item):
        projection = await self._projection(session, item)
        if projection.readiness != "ready" or projection.file is None:
            return projection.readiness
        pending = (await session.execute(text("""
            select id from public.model_structure_extractions
            where org_id=:org_id and quick_review_item_id=:item_id
              and status in ('pending','running') limit 1
        """), {"org_id": item.org_id, "item_id": item.id})).scalar_one_or_none()
        return "processing" if pending is not None else "ready"

    async def preview(self, principal, item_id, *, project_id=None):
        async def operation(session):
            item = await self._item(session, principal, item_id)
            create_policy = await self._projects.load_organization_policy(
                session, principal, principal.requested_org_id, "project.create")
            can_create = (await self._authorizer.evaluate_in_transaction(session, create_policy.request)).allowed
            state, token = "pristine", None
            if project_id is not None:
                authority, root, state = await self._destination(session, principal, project_id)
                token = self._structure_version(principal, project_id, authority.structure_epoch)
            readiness = await self._readiness(session, item)
            return {"project_id": str(project_id) if project_id else None, "destination_state": state,
                "structure_version": token, "readiness": readiness,
                "can_assign": readiness == "ready" and (project_id is not None or can_create),
                "can_create_project": can_create}
        return await self._run(principal, operation)

    async def assign(self, principal, item_id, *, command, operation_id, idempotency_key):
        request_hash = hashlib.sha256(json.dumps({"command": "quick-review.assign",
            "org_id": str(principal.requested_org_id), "actor_user_id": str(principal.user_id),
            "item_id": str(item_id), "payload": command.fingerprint_payload()},
            sort_keys=True, separators=(",", ":")).encode()).hexdigest()

        async def operation(session):
            await self._source_authority(session, principal, item_id)
            await activate_app_request_executor(session)
            try:
                replay = await command_replay(session, actor_user_id=principal.user_id,
                    command_kind="quick-review.assign", idempotency_key=idempotency_key, request_hash=request_hash)
            except IdempotencyConflict as error:
                raise VersionedApiError(409, "IDEMPOTENCY_CONFLICT", "This idempotency key was used for another request.") from error
            if replay is not None:
                # Another same-key transaction may have committed while we
                # waited: replay always rechecks the now-current content owner.
                await self._source_authority(session, principal, item_id)
                return replay
            item = await self._item(session, principal, item_id, lock=True)
            file = (await session.execute(select(ProjectFile).where(
                ProjectFile.org_id == item.org_id, ProjectFile.quick_review_item_id == item.id,
                ProjectFile.deleted_at.is_(None),
            ).with_for_update().execution_options(populate_existing=True))).scalar_one_or_none()
            if file is None or file.current_version_id is None:
                raise VersionedApiError(409, "PROCESSING_NOT_READY", "Wait for the file upload and processing to finish.")
            threads = list((await session.execute(select(Thread).where(
                Thread.org_id == item.org_id, Thread.quick_review_item_id == item.id,
            ).order_by(Thread.id).with_for_update().execution_options(populate_existing=True))).scalars())
            readiness = await self._readiness(session, item)
            if readiness != "ready":
                raise VersionedApiError(409, "PROCESSING_NOT_READY", "Wait for file processing to finish.", details={"readiness": readiness})
            version = (await session.execute(select(FileVersion).where(
                FileVersion.org_id == item.org_id, FileVersion.id == file.current_version_id,
            ).with_for_update())).scalar_one_or_none()
            if version is None or version.content_hash is None or len(version.content_hash) != 64:
                raise VersionedApiError(409, "FILESET_INCOMPLETE", "The file is not finalized content.")
            if any(thread.file_version_id != version.id for thread in threads):
                raise VersionedApiError(409, "FILESET_INCOMPLETE", "A comment refers to a different file snapshot.")
            project_id = command.project_id
            if project_id is None:
                project = await ProjectAccessService(self._database).create_project_in_session(
                    session, principal, item.org_id, command.new_project, revisionless=True)
                project_id = project.id
            authority, root, state = await self._destination(session, principal, project_id, lock=True)
            if state != command.expected_destination_state or (command.project_id is not None and not matches_structure_version(
                command.structure_version, secret=get_settings().event_cursor_secret,
                organization_id=item.org_id, project_id=project_id, principal_user_id=principal.user_id,
                epoch=authority.structure_epoch,
            )):
                raise VersionedApiError(409, "STRUCTURE_VERSION_CONFLICT", "The destination changed; refresh and retry.")
            # Normal SQL owner rescope; the existing timestamp triggers omit
            # owner-only writes. Source bytes, versions, and worker provenance
            # are deliberately not rewritten.
            # File names may repeat within a project (R184).
            file.project_id, file.quick_review_item_id = project_id, None
            await session.flush()
            now = datetime.now(UTC)
            try:
                leaf = await create_definition_baseline(session, organization_id=item.org_id,
                    project_id=project_id, actor_user_id=principal.user_id, definition_id=uuid4(),
                    name=command.part_name, kind="part", file_ids=[file.id], now=now)
            except PartMembershipRepositoryError as error:
                raise _baseline_error(error) from error
            leaf.part.part_number = command.part_number.strip() or None if command.part_number else None
            usage_id, root_release = None, None
            if state == "pristine":
                usage_id = uuid4()
                root_release, _ = await create_assembly_initial_release(session, organization_id=item.org_id,
                    project_id=project_id, actor_user_id=principal.user_id, assembly=root, now=now,
                    initial_usages=[InitialAssemblyUsage(usage_id=usage_id, child_part_id=leaf.part.id,
                        occurrence_name=None, reference_designator=None,
                        local_transform=tuple(IDENTITY_TRANSFORM), sort_order=0)])
                leaf.part.parent_part_id = root.id
            for thread in threads:
                thread.project_id, thread.quick_review_item_id = project_id, None
                thread.part_id, thread.checkin_id = leaf.part.id, leaf.release.promoted_checkin_id
                thread.release_node_id = leaf.release.id
            item.state, item.updated_at = "assigned", now
            assignment = QuickReviewAssignment(quick_review_item_id=item.id, org_id=item.org_id,
                file_id=file.id, file_version_id=version.id, project_id=project_id, part_id=leaf.part.id,
                part_release_id=leaf.release.id, created_root_release_id=root_release.id if root_release else None,
                assigned_by=principal.user_id, operation_id=operation_id, assigned_at=now)
            session.add(assignment)
            await session.flush()
            epoch = await bump_structure_epoch(session, organization_id=item.org_id, project_id=project_id)
            result = {"quick_review_item_id": str(item.id), "file_id": str(file.id), "file_version_id": str(version.id),
                "project_id": str(project_id), "part_id": str(leaf.part.id), "part_release_id": str(leaf.release.id),
                "part_checkin_id": str(leaf.release.promoted_checkin_id),
                "created_root_release_id": str(root_release.id) if root_release else None,
                "root_part_id": str(root.id), "current_root_release_id": str(root.current_release_id),
                "usage_id": str(usage_id) if usage_id else None, "placement": "placed" if usage_id else "unplaced",
                "part_revision_number": 1, "structure_version": self._structure_version(principal, project_id, epoch),
                "operation_id": str(operation_id), "assigned_at": now.isoformat()}
            await store_receipt(session, actor_user_id=principal.user_id, command_kind="quick-review.assign",
                idempotency_key=idempotency_key, organization_id=item.org_id, operation_id=operation_id,
                request_hash=request_hash, project_id=project_id, result=result)
            await session.execute(text("""
                select public.append_domain_event(p_dedupe_key=>:dedupe, p_event_type=>'quick-review.changed.v1',
                  p_scope_kind=>'self', p_project_id=>null, p_organization_id=>null, p_subject_user_id=>:actor,
                  p_aggregate_type=>'quick_review', p_aggregate_id=>:item_id, p_actor_user_id=>:actor,
                  p_operation_id=>:operation_id, p_occurred_at=>:now,
                  p_payload=>jsonb_build_object('quick_review_item_id',cast(:item_id as uuid)), p_tenant_org_id=>:org_id)
            """), {"dedupe": f"quick-review-assignment:{item.id}", "actor": principal.user_id, "item_id": item.id,
                "operation_id": operation_id, "now": now, "org_id": item.org_id})
            await emit_product_structure_changed(session, org_id=item.org_id, project_id=project_id,
                actor_user_id=principal.user_id, operation_id=operation_id, receipt_identity=str(operation_id),
                kind="placed" if usage_id else "created", usage_id=usage_id)
            return result
        return await self._run(principal, operation)
