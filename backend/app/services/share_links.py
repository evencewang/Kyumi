"""Sharing commands and capability-scoped reads. All authorization lives here."""
from __future__ import annotations

import hashlib
import json
from contextlib import asynccontextmanager
from dataclasses import replace
from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import text

from app.api.contracts import VersionedApiError
from app.auth import InteractiveUserPrincipal, TenantContextMode
from app.authorization.engine import PolicyEvaluator
from app.authorization.transaction import require_allowed
from app.core.unit_of_work import activate_app_request_executor, principal_transaction
from app.repositories.organization_project import OrganizationProjectRepository
from app.repositories.share_snapshots import capture_share
from app.schemas.share_links import CreateShareLinkCommand, ShareLinkProjection, ShareSettings, UpdateShareLinkCommand
from app.schemas.snapshot_sharing import PublicSnapshotProjection, PublicSnapshotResourceProjection
from app.services.share_access import ShareIdentity, evaluate_share_access, require_share_role, resource_lifetime, unavailable, verify_signed_lifetime
from app.services.snapshot_sharing import RepositorySnapshotSharingService
from app.services.security_audit import append_security_audit_event, share_audit_state
from app.services.security_audit_expiry import append_due_share_expiry


def token_digest(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


class ShareLinkService(RepositorySnapshotSharingService):
    @asynccontextmanager
    async def capability_transaction(self, capability: str, identity: ShareIdentity | None = None):
        """A valid capability chooses a tenant, never a role or a user from input."""
        token = self._decode(capability)
        async with self._database.session() as session:
            async with session.begin():
                await session.execute(text("""select
                    set_config('app.current_org_id',:org,true),
                    set_config('app.current_user_id',:user_id,true),
                    set_config('request.jwt.claim.sub',:user_id,true),
                    set_config('request.jwt.claim.role','authenticated',true),
                    set_config('request.jwt.claims','{}',true),
                    set_config('app.current_access_kind','share_link',true),
                    set_config('app.current_grant_id','',true),
                    set_config('app.current_share_link_id',:link,true)"""),
                    {"org": str(token.organization_id), "link": str(token.link_id),
                     "user_id": str(identity.user_id) if identity and identity.user_id else ""})
                row = (await session.execute(text("""select link.* from public.node_snapshot_share_links link
                    join public.organizations org on org.org_id=link.org_id and org.id=link.org_id
                    join public.projects project on project.org_id=link.org_id and project.id=link.project_id
                    where link.org_id=cast(:org as uuid) and link.id=cast(:link as uuid)
                      and link.generation=:generation and link.revoked_at is null
                      and link.expires_at>clock_timestamp() and org.lifecycle_state='active'
                      and project.status <> 'archived'
                    """), {"org": str(token.organization_id),
                        "link": str(token.link_id), "generation": token.generation})).mappings().one_or_none()
                if row is None:
                    raise unavailable()
                self._require_unexpired(row)
                yield session, row
                # The caller may have waited for locks or prepared a response.
                # Reject before this transaction can commit an expired grant.
                self._require_unexpired(row)

    @asynccontextmanager
    async def share_transaction(self, capability: str, identity: ShareIdentity | None = None,
                                visitor_token: str | None = None, required_role: str = "view",
                                write: bool = False):
        identity = identity or ShareIdentity()
        async with self.capability_transaction(capability, identity) as (session, link):
            if link.get("access_mode") == "project_guest":
                raise VersionedApiError(409, "SHARE_ACCEPT_REQUIRED", "Sign in and open this invitation in the project workspace.")
            visitor_id = None
            visitor_expires_at = None
            if visitor_token and identity.user_id is None:
                visitor = (await session.execute(text("""select * from public.share_link_visitors
                    where org_id=cast(:org as uuid) and share_link_id=cast(:link as uuid)
                      and session_digest=:digest and session_expires_at>clock_timestamp()
                      and email_verified_at is not null"""), {"org": str(link["org_id"]),
                    "link": str(link["id"]), "digest": token_digest(visitor_token)})).mappings().one_or_none()
                if visitor:
                    identity = ShareIdentity(email=visitor["email"], email_verified=True,
                                             display_name=visitor["display_name"])
                    visitor_id = visitor["id"]
                    visitor_expires_at = visitor["session_expires_at"]
            access = await self._access(session, link, identity, visitor_id)
            require_share_role(access, required_role)
            # Row locks require UPDATE privilege. Enter the existing executor only
            # after the policy allows this read, then lock and re-authorize fresh facts.
            await activate_app_request_executor(session)
            link = await self.lock_link(session, link)
            self._require_unexpired(link, visitor_expires_at)
            access = await self._access(session, link, identity, visitor_id, lock=True)
            require_share_role(access, required_role)
            self._require_unexpired(link, visitor_expires_at)
            access = replace(access, authority_expires_at=min(link["expires_at"], visitor_expires_at)
                             if visitor_expires_at is not None else link["expires_at"])
            yield session, link, access
            self._require_unexpired(link, visitor_expires_at)

    @staticmethod
    def _require_unexpired(link, visitor_expires_at=None):
        now = datetime.now(UTC)
        if link["expires_at"] <= now:
            raise unavailable()
        if visitor_expires_at is not None and visitor_expires_at <= now:
            raise VersionedApiError(403, "SHARE_IDENTITY_REQUIRED",
                                    "Verify an invited email address again to open this share.")

    async def lock_link(self, session, link):
        current = (await session.execute(text("""select * from public.node_snapshot_share_links
            where org_id=cast(:org as uuid) and id=cast(:link as uuid) and generation=:generation
              and revoked_at is null and expires_at>clock_timestamp() for share"""),
            {"org": str(link["org_id"]), "link": str(link["id"]), "generation": link["generation"]})).mappings().one_or_none()
        if current is None:
            raise unavailable()
        # The WHERE clause can pass before FOR SHARE waits. A row lock does not
        # stop wall-clock expiry, so check the returned facts after the wait.
        self._require_unexpired(current)
        return current

    async def _access(self, session, link, identity, visitor_id, *, lock=False):
        is_member, member_role, member_download = False, None, False
        if identity.user_id:
            is_member = bool((await session.execute(text("""select 1 from public.org_members
                where org_id=cast(:org as uuid) and user_id=cast(:user as uuid)""" + (" for share" if lock else "")),
                {"org": str(link["org_id"]), "user": str(identity.user_id)})).scalar_one_or_none())
            if is_member:
                principal = replace(identity.principal or InteractiveUserPrincipal(identity.user_id),
                    requested_org_id=link["org_id"], tenant_context_mode=TenantContextMode.REQUIRED)
                policy = await OrganizationProjectRepository().load_project_policy(session, principal, link["project_id"], "files.read")
                evaluator = PolicyEvaluator()
                allowed = lambda action: evaluator.evaluate(replace(policy.request, action_key=action)).allowed
                if allowed("files.read"):
                    member_role, member_download = "view", True
                    if allowed("threads.write"):
                        member_role = "comment"
                    if allowed("part.edit_members") and allowed("files.write"):
                        member_role = "edit"
        access = evaluate_share_access(link, identity, is_member=is_member, visitor_id=visitor_id,
                                       member_role=member_role, member_can_download=member_download)
        if not (link.get("snapshot_payload") or {}).get("occurrences"):
            # Old links prove only a revision/fileset, not the new immutable
            # occurrence/proposal baseline. Keep their historical viewing contract.
            access = replace(access, role="view", can_comment=False, can_edit=False)
        return access

    async def _manager(self, session, principal, project_id, action="share_links.manage"):
        policy = await OrganizationProjectRepository().load_project_policy(session, principal, project_id, action)
        require_allowed(PolicyEvaluator().evaluate(policy.request))
        session.info["kyumi.authorized_org_access"] = True
        return policy

    def _link_projection(self, row, accepted_guests=(), invited_members=()) -> ShareLinkProjection:
        navigation = (row.get("snapshot_payload") or {}).get("navigation") or {}
        fields = {key: row[key] for key in (
            "id", "project_id", "part_id", "subject_kind", "draft_id", "label", "audience", "role",
            "allow_download", "recipient_grants", "expires_at", "created_at", "revoked_at", "revision")}
        return ShareLinkProjection.model_validate({**fields, "release_node_id": row["node_id"],
            "access_mode": row.get("access_mode", "snapshot"),
            "occurrence_path": row.get("origin_occurrence_path") or [],
            "structure_mode": navigation.get("structure_mode", "live"),
            "context_root_part_id": navigation.get("context_root_part_id"),
            "context_release_node_id": navigation.get("context_release_node_id"),
            "accepted_guests": accepted_guests,
            "invited_members": invited_members,
            "capability": self._codec.encode(organization_id=row["org_id"], link_id=row["id"], generation=row["generation"])})

    async def _accepted_guests(self, session, organization_id, link_ids):
        if not link_ids:
            return {}
        rows = (await session.execute(text("""select g.share_link_id,g.user_id,g.accepted_email as email,l.expires_at
            from public.project_guest_access g
            join public.node_snapshot_share_links l on l.org_id=g.org_id and l.id=g.share_link_id
            join public.projects p on p.org_id=g.org_id and p.id=g.project_id
            where g.org_id=cast(:org as uuid) and g.share_link_id=any(cast(:links as uuid[]))
              and l.access_mode='project_guest'
              and l.revoked_at is null and l.expires_at>clock_timestamp() and p.status<>'archived'
              and (l.audience='anyone' or (l.audience='restricted'
                and l.recipient_grants @> jsonb_build_array(jsonb_build_object('email',g.accepted_email))))
              and not exists(select 1 from public.org_members m where m.org_id=g.org_id and m.user_id=g.user_id)
            order by g.created_at,g.id"""), {"org": str(organization_id), "links": [str(value) for value in link_ids]})).mappings().all()
        grouped = {}
        for row in rows:
            grouped.setdefault(row["share_link_id"], []).append({key: row[key] for key in ("user_id", "email", "expires_at")})
        return grouped

    async def _invited_members(self, session, organization_id, link_ids):
        """Existing org access does not depend on this link or record a link open."""
        if not link_ids:
            return {}
        rows = (await session.execute(text("""select l.id as share_link_id,m.user_id,
                lower(btrim(p.email)) as email,m.role_key
            from public.node_snapshot_share_links l
            join public.org_members m on m.org_id=l.org_id
            join public.profiles p on p.id=m.user_id
            where l.org_id=cast(:org as uuid) and l.id=any(cast(:links as uuid[]))
              and l.access_mode='project_guest' and l.audience='restricted'
              and l.recipient_grants @> jsonb_build_array(jsonb_build_object('email',lower(btrim(p.email))))
            order by lower(btrim(p.email)),m.user_id"""),
            {"org": str(organization_id), "links": [str(value) for value in link_ids]})).mappings().all()
        grouped = {}
        for row in rows:
            grouped.setdefault(row["share_link_id"], []).append({key: row[key] for key in ("user_id", "email", "role_key")})
        return grouped

    async def create(self, principal: InteractiveUserPrincipal, project_id: UUID,
                     command: CreateShareLinkCommand) -> ShareLinkProjection:
        if command.access_mode != "project_guest":
            raise VersionedApiError(422, "SHARE_MODE_INVALID", "New links invite signed-in guests to a project.")
        self._require_guest_settings(command, require_recipient=True)
        return await self._create_link(principal, project_id, command.model_copy(update={"allow_download": True}))

    @staticmethod
    def _require_guest_settings(settings, *, require_recipient=False):
        if settings.role not in {"view", "comment"} or any(
            recipient.role not in {"view", "comment"} for recipient in settings.recipient_grants
        ):
            raise VersionedApiError(422, "SHARE_GUEST_PRESET_INVALID", "Choose View or Comment for project guests.")
        if require_recipient and settings.audience == "restricted" and not settings.recipient_grants:
            raise VersionedApiError(422, "SHARE_RECIPIENT_REQUIRED", "Add at least one recipient email.")

    async def _create_link(self, principal: InteractiveUserPrincipal, project_id: UUID,
                           command: CreateShareLinkCommand) -> ShareLinkProjection:
        """Persist a validated link. Legacy snapshot fixtures use this boundary."""
        if command.expires_at <= datetime.now(UTC):
            raise VersionedApiError(422, "SHARE_EXPIRY_INVALID", "Choose an expiry in the future.")
        async with principal_transaction(self._database, principal, repeatable_read=True) as session:
            await self._manager(session, principal, project_id, "share_links.create")
            payload, files = await capture_share(session, principal.requested_org_id, project_id, command)
            if command.access_mode == "project_guest":
                payload["navigation"] = {"structure_mode": command.structure_mode,
                    "context_root_part_id": str(command.context_root_part_id) if command.context_root_part_id else None,
                    "context_release_node_id": str(command.context_release_node_id) if command.context_release_node_id else None}
            await activate_app_request_executor(session)
            link_id = uuid4()
            checkin = payload["checkin"] or {}
            values = {"id": str(link_id), "org": str(principal.requested_org_id), "project": str(project_id),
                "part": str(command.part_id), "node": payload["node"]["id"], "creator": str(principal.user_id),
                "project_name": payload["project"]["name"], "part_name": payload["part"]["name"],
                "node_kind": payload["node"]["kind"], "node_label": payload["node"]["label"],
                "node_state": payload["node"]["state"], "checkin": checkin.get("id"),
                "checkin_owner": payload["checkin_owner_node_id"], "seq": checkin.get("seq"),
                "note": checkin.get("note"), "tags": checkin.get("tags", []),
                "checked_at": datetime.fromisoformat(checkin["checked_in_at"]) if checkin else None,
                "draft": payload["draft_id"], "subject_kind": payload["subject_kind"],
                "label": command.label, "audience": command.audience, "role": command.role,
                "downloads": command.allow_download, "recipients": json.dumps([g.model_dump() for g in command.recipient_grants]),
                "expires": command.expires_at, "snapshot": json.dumps(payload),
                "path": [str(value) for value in command.occurrence_path], "access_mode": command.access_mode}
            row = (await session.execute(text("""insert into public.node_snapshot_share_links
                (id,org_id,project_id,part_id,node_id,created_by,project_name,part_name,node_kind,node_label,node_state,
                 checkin_id,checkin_owner_node_id,checkin_seq,checkin_note,checkin_tags,checked_in_at,
                 draft_id,subject_kind,label,audience,role,allow_download,recipient_grants,expires_at,snapshot_payload,origin_occurrence_path,access_mode)
                values (cast(:id as uuid),cast(:org as uuid),cast(:project as uuid),cast(:part as uuid),cast(:node as uuid),
                 cast(:creator as uuid),:project_name,:part_name,:node_kind,:node_label,:node_state,
                 cast(:checkin as uuid),cast(:checkin_owner as uuid),:seq,:note,:tags,:checked_at,
                 cast(:draft as uuid),:subject_kind,:label,:audience,:role,:downloads,cast(:recipients as jsonb),
                 :expires,cast(:snapshot as jsonb),cast(:path as uuid[]),:access_mode) returning *"""), values)).mappings().one()
            for ordinal, file in enumerate(files, 1):
                await session.execute(text("""insert into public.node_snapshot_share_files
                    (org_id,share_link_id,ordinal,file_id,file_version_id,file_name,file_type,role,version_number,
                     mime_type,source_storage_path,part_id,release_node_id)
                    values (cast(:org as uuid),cast(:link as uuid),:ordinal,cast(:file_id as uuid),cast(:file_version_id as uuid),
                     :file_name,:file_type,:role,:version_number,:mime_type,:source_storage_path,cast(:part_id as uuid),cast(:release_node_id as uuid))"""),
                    {**{key: str(value) if isinstance(value, UUID) else value for key, value in file.items()},
                     "org": str(principal.requested_org_id), "link": str(link_id), "ordinal": ordinal})
            by_id = {occ["id"]: occ for occ in payload["occurrences"]}
            for occ in payload["occurrences"]:
                await session.execute(text("""insert into public.node_snapshot_share_nodes
                    (org_id,share_link_id,part_id,release_node_id,draft_id,parent_part_id,depth,occurrence_id,parent_occurrence_id,occurrence_path)
                    values (cast(:org as uuid),cast(:link as uuid),cast(:part as uuid),cast(:release as uuid),cast(:draft as uuid),
                     cast(:parent_part as uuid),:depth,cast(:occ as uuid),cast(:parent_occ as uuid),cast(:path as uuid[]))"""),
                    {"org": str(principal.requested_org_id), "link": str(link_id), "part": occ["part_id"],
                     "release": occ["release_node_id"], "draft": occ["draft_id"], "depth": len(occ["occurrence_path"]),
                     "parent_part": by_id[occ["parent_id"]]["part_id"] if occ["parent_id"] else None,
                     "occ": occ["id"], "parent_occ": occ["parent_id"], "path": occ["occurrence_path"]})
            invited = await self._invited_members(session, principal.requested_org_id, [link_id])
            await append_security_audit_event(
                session, org_id=principal.requested_org_id, project_id=project_id,
                actor_user_id=principal.user_id, event_type="share_link_created",
                source_key=f"share:{link_id}:created", resource_type="share_link", resource_id=link_id,
                after_state=share_audit_state(row),
            )
            return self._link_projection(row, invited_members=invited.get(link_id, []))

    async def list_links(self, principal, project_id):
        async with principal_transaction(self._database, principal) as session:
            await self._manager(session, principal, project_id)
            rows = (await session.execute(text("""select * from public.node_snapshot_share_links
                where org_id=cast(:org as uuid) and project_id=cast(:project as uuid)
                order by created_at desc,id desc limit 500"""), {"org": str(principal.requested_org_id),
                "project": str(project_id)})).mappings().all()
            accepted = await self._accepted_guests(session, principal.requested_org_id, [row["id"] for row in rows])
            invited = await self._invited_members(session, principal.requested_org_id, [row["id"] for row in rows])
            return {"links": [self._link_projection(row, accepted.get(row["id"], []), invited.get(row["id"], [])) for row in rows]}

    async def update(self, principal, project_id, link_id, command: UpdateShareLinkCommand | None):
        async with principal_transaction(self._database, principal) as session:
            await self._manager(session, principal, project_id)
            await activate_app_request_executor(session)
            params = {"org": str(principal.requested_org_id), "project": str(project_id), "link": str(link_id)}
            await session.execute(text("select pg_advisory_xact_lock(hashtextextended(:key,0))"),
                                  {"key": f"security-audit-share:{link_id}"})
            row = (await session.execute(text("""select * from public.node_snapshot_share_links
                where org_id=cast(:org as uuid) and project_id=cast(:project as uuid) and id=cast(:link as uuid) for update"""), params)).mappings().one_or_none()
            if row is None:
                raise unavailable()
            await append_due_share_expiry(session, row)
            if command is None:
                updated = (await session.execute(text("""update public.node_snapshot_share_links set
                    revoked_at=coalesce(revoked_at,clock_timestamp()),revoked_by=coalesce(revoked_by,cast(:user as uuid)),
                    revision=revision+1 where org_id=cast(:org as uuid) and id=cast(:link as uuid) returning *"""),
                    {**params, "user": str(principal.user_id)})).mappings().one()
            else:
                if row["revoked_at"] is not None:
                    raise unavailable()
                settings = ShareSettings.model_validate({**{key: row[key] for key in ShareSettings.model_fields},
                                                         **command.model_dump(exclude_unset=True)})
                if row.get("access_mode") == "project_guest":
                    self._require_guest_settings(settings)
                    settings = settings.model_copy(update={"allow_download": True})
                if not (row.get("snapshot_payload") or {}).get("occurrences") and (
                    settings.role != "view" or any(grant.role != "view" for grant in settings.recipient_grants)
                ):
                    raise VersionedApiError(409, "SHARE_LEGACY_VIEW_ONLY",
                        "Create a new share link to enable comments or proposed changes.")
                if settings.expires_at <= datetime.now(UTC):
                    raise VersionedApiError(422, "SHARE_EXPIRY_INVALID", "Choose an expiry in the future.")
                updated = (await session.execute(text("""update public.node_snapshot_share_links set audience=:audience,
                    role=:role,allow_download=:download,recipient_grants=cast(:recipients as jsonb),label=:label,
                    expires_at=:expires,revision=revision+1 where org_id=cast(:org as uuid) and id=cast(:link as uuid) returning *"""),
                    {**params, "audience": settings.audience, "role": settings.role, "download": settings.allow_download,
                     "recipients": json.dumps([g.model_dump() for g in settings.recipient_grants]), "label": settings.label,
                     "expires": settings.expires_at})).mappings().one()
            before, after = share_audit_state(row), share_audit_state(updated)
            revoked = row["revoked_at"] is None and updated["revoked_at"] is not None
            if revoked or before != after:
                await append_security_audit_event(
                    session, org_id=principal.requested_org_id, project_id=project_id,
                    actor_user_id=principal.user_id,
                    event_type="share_link_revoked" if revoked else "share_link_permissions_changed",
                    source_key=f"share:{link_id}:revision:{updated['revision']}",
                    resource_type="share_link", resource_id=link_id,
                    before_state={**before, "revoked": row["revoked_at"] is not None},
                    after_state={**after, "revoked": updated["revoked_at"] is not None},
                )
            accepted = await self._accepted_guests(session, principal.requested_org_id, [updated["id"]])
            invited = await self._invited_members(session, principal.requested_org_id, [updated["id"]])
            return self._link_projection(updated, accepted.get(updated["id"], []), invited.get(updated["id"], []))

    async def resolve(self, capability: str, *, identity=None, visitor_token=None):
        async with self.share_transaction(capability, identity, visitor_token) as (session, link, access):
            projection, _manifest = await self._repository.build_snapshot_payload(session, link)
            if not projection.get("occurrences"):
                # Old exact-revision links remain renderable; never invent a wider subtree.
                projection["target_occurrence_id"] = str(link["id"])
                projection["occurrences"] = [{"id": str(link["id"]), "parent_id": None,
                    "part_id": str(link["part_id"]), "release_node_id": str(link["node_id"]),
                    "draft_id": None, "name": link["part_name"], "part_number": None,
                    "kind": "part", "revision_number": None, "occurrence_path": [],
                    "file_version_ids": [item["file_version_id"] for item in projection["files"]]}]
            projection.update(expires_at=link["expires_at"], permissions=access.projection(),
                              issues=await self.issues(session, link))
            if not (link.get("snapshot_payload") or {}).get("occurrences"):
                projection["permissions"]["legacy_notice"] = "This older share supports viewing and its existing download settings. New invitations open the project workspace."
            return PublicSnapshotProjection.model_validate(projection)

    async def resource(self, capability: str, *, file_version_id: UUID, resource_kind: str,
                       identity=None, visitor_token=None, page_number=0):
        async with self.share_transaction(capability, identity, visitor_token) as (session, link, access):
            expires_at = getattr(access, "authority_expires_at", None) or link["expires_at"]
            if resource_kind == "source" and not access.can_download:
                raise VersionedApiError(403, "SHARE_DOWNLOAD_DISABLED", "Downloads are disabled for this share.")
            _projection, manifest = await self._repository.build_snapshot_payload(session, link)
            entry = next((file for file in manifest["files"] if file["file_version_id"] == str(file_version_id)), None)
            if entry is None:
                raise unavailable()
            page_count = None
            inline_url = None
            if resource_kind == "display" and entry.get("preview_source"):
                from app.services.share_previews import prepare_preview
                inline_url, page_count = await prepare_preview(self._storage, link, file_version_id, entry, page_number)
                selected = None
                mime = "image/png"
            elif resource_kind == "source":
                selected, mime = entry["source"], entry["mime_type"]
            else:
                selected = next((item for item in entry["artifacts"] if item["kind"] == resource_kind), None)
                mime = {"glb": "model/gltf-binary", "png": "image/png"}.get(selected.get("format") if selected else "", "application/octet-stream")
            if selected is None and inline_url is None:
                raise unavailable()
            seconds, grant_expiry = resource_lifetime(expires_at)
            url = inline_url or self._storage.create_signed_url(selected["bucket"], selected["storage_path"], seconds,
                **({"download": True} if resource_kind == "source" else {}))
            if inline_url is None:
                verify_signed_lifetime(expires_at, seconds)
            resource_lifetime(expires_at)
            return PublicSnapshotResourceProjection(file_version_id=file_version_id, resource_kind=resource_kind,
                url=url, expires_at=grant_expiry, mime_type=mime,
                page_number=page_number if page_count is not None else None, page_count=page_count)

    async def issues(self, session, link):
        rows = (await session.execute(text("""select t.id,t.part_id,t.release_node_id,t.title,t.body,
                t.thread_type::text as kind,t.status::text as state,t.created_at,
                coalesce(t.author_display_name,p.full_name,'Someone') as author_name
            from public.threads t left join public.profiles p on p.id=t.created_by
            where t.org_id=cast(:org as uuid) and t.project_id=cast(:project as uuid)
              and t.archived_at is null and (exists (select 1 from public.node_snapshot_share_nodes n
                where n.org_id=t.org_id and n.share_link_id=cast(:link as uuid)
                  and n.part_id=t.part_id and n.release_node_id=t.release_node_id)
                or (t.part_id=cast(:part as uuid) and t.release_node_id=cast(:release as uuid)))
            order by t.created_at,t.id"""), {"org": str(link["org_id"]), "project": str(link["project_id"]),
                "link": str(link["id"]), "part": str(link["part_id"]), "release": str(link["node_id"])})).mappings().all()
        from app.services.share_pins import load_shared_pins
        pins = await load_shared_pins(session, link)
        result = []
        for row in rows:
            comments = (await session.execute(text("""select m.id,m.body,m.created_at,
                coalesce(m.author_display_name,p.full_name,'Someone') as author_name
                from public.thread_messages m left join public.profiles p on p.id=m.author_id
                where m.org_id=cast(:org as uuid) and m.thread_id=cast(:issue as uuid)
                order by m.created_at,m.id"""), {"org": str(link["org_id"]), "issue": str(row["id"])})).mappings().all()
            result.append({**dict(row), "comments": [dict(comment) for comment in comments], "pins": pins.get(str(row["id"]), [])})
        return result

    async def _visitor(self, session, link, access):
        if access.is_member:
            return None
        if access.visitor_id:
            return access.visitor_id
        visitor_id = uuid4()
        await session.execute(text("""insert into public.share_link_visitors
            (id,org_id,share_link_id,display_name,email,email_verified_at,user_id)
            values (cast(:id as uuid),cast(:org as uuid),cast(:link as uuid),:name,:email,clock_timestamp(),cast(:user as uuid))"""),
            {"id": str(visitor_id), "org": str(link["org_id"]), "link": str(link["id"]),
             "name": access.identity.display_name, "email": access.identity.email,
             "user": str(access.identity.user_id) if access.identity.user_id else None})
        return visitor_id

    async def comment(self, command, issue_id: UUID, identity=None):
        async with self.share_transaction(command.capability, identity, command.visitor_token, "comment", True) as (session, link, access):
            issue = (await session.execute(text("""select t.id,t.status,t.archived_at from public.threads t
                where t.org_id=cast(:org as uuid) and t.project_id=cast(:project as uuid)
                  and t.id=cast(:issue as uuid) and (exists (select 1 from public.node_snapshot_share_nodes n
                  where n.org_id=t.org_id and n.share_link_id=cast(:link as uuid)
                    and n.part_id=t.part_id and n.release_node_id=t.release_node_id)
                  or (t.part_id=cast(:part as uuid) and t.release_node_id=cast(:release as uuid))) for update of t"""),
                {"org": str(link["org_id"]), "project": str(link["project_id"]), "issue": str(issue_id),
                 "link": str(link["id"]), "part": str(link["part_id"]), "release": str(link["node_id"])})).mappings().one_or_none()
            if not issue:
                raise unavailable()
            if issue["archived_at"] or issue["status"] in ("closed", "resolved"):
                raise VersionedApiError(409, "ISSUE_CLOSED", "This issue no longer accepts comments.")
            visitor_id = await self._visitor(session, link, access)
            return dict((await session.execute(text("""insert into public.thread_messages
                (id,org_id,thread_id,author_id,visitor_id,author_display_name,body,message_type)
                values (gen_random_uuid(),cast(:org as uuid),cast(:issue as uuid),cast(:user as uuid),cast(:visitor as uuid),:name,:body,'comment')
                returning id,body,created_at,author_display_name as author_name"""),
                {"org": str(link["org_id"]), "issue": str(issue_id), "user": str(access.identity.user_id) if access.is_member else None,
                 "visitor": str(visitor_id) if visitor_id else None, "name": access.identity.display_name, "body": command.body})).mappings().one())

    async def create_issue(self, command, identity=None):
        async with self.share_transaction(command.capability, identity, command.visitor_token, "comment", True) as (session, link, access):
            occurrence = next((occ for occ in (link["snapshot_payload"] or {}).get("occurrences", [])
                               if occ["id"] == str(command.occurrence_id)), None)
            if occurrence is None:
                raise unavailable()
            visitor_id = await self._visitor(session, link, access)
            row = (await session.execute(text("""insert into public.threads
                (id,org_id,project_id,part_id,release_node_id,created_by,visitor_id,author_display_name,title,body,thread_type)
                values (gen_random_uuid(),cast(:org as uuid),cast(:project as uuid),cast(:part as uuid),cast(:release as uuid),
                  cast(:user as uuid),cast(:visitor as uuid),:name,:title,:body,cast(:kind as thread_type))
                returning id,part_id,release_node_id,title,body,thread_type::text as kind,status::text as state,created_at"""),
                {"org": str(link["org_id"]), "project": str(link["project_id"]), "part": occurrence["part_id"],
                 "release": occurrence["release_node_id"], "user": str(access.identity.user_id) if access.is_member else None,
                 "visitor": str(visitor_id) if visitor_id else None, "name": access.identity.display_name,
                 "title": command.title, "body": command.body, "kind": command.kind})).mappings().one()
            return {**dict(row), "author_name": access.identity.display_name, "comments": []}
