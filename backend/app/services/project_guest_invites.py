"""Exchange an email invitation for revocable project guest access."""
from uuid import uuid4

from sqlalchemy import text

from app.api.contracts import VersionedApiError
from app.core.unit_of_work import activate_app_request_executor
from app.repositories.share_snapshots import capture_share
from app.schemas.share_links import CreateShareLinkCommand
from app.services.security_audit import append_security_audit_event


async def share_entry(service, capability):
    async with service.capability_transaction(capability) as (_session, link):
        mode = link.get("access_mode", "snapshot")
        return {"access_mode": mode, "audience": link["audience"], "requires_sign_in": mode == "project_guest"}


async def accept_project_guest(service, capability, identity):
    if identity.user_id is None:
        raise VersionedApiError(401, "SHARE_ACCOUNT_REQUIRED", "Sign in or create an account to accept this invitation.")
    if not identity.email_verified or not identity.email:
        raise VersionedApiError(403, "SHARE_VERIFIED_EMAIL_REQUIRED", "Verify your account email before accepting this invitation.")
    async with service.capability_transaction(capability, identity) as (session, link):
        if link.get("access_mode") != "project_guest":
            raise VersionedApiError(409, "SHARE_LEGACY_SNAPSHOT", "This link opens in the shared snapshot viewer.")
        params = {"org": str(link["org_id"]), "user": str(identity.user_id)}

        async def member_role():
            return (await session.execute(text("""select role_key from public.org_members
                where org_id=cast(:org as uuid) and user_id=cast(:user as uuid)"""), params)).scalar_one_or_none()

        def require_recipient(role, current):
            if role is not None or current["audience"] == "anyone":
                return
            if current["audience"] != "restricted" or not any(
                item.get("email", "").strip().lower() == identity.email.strip().lower()
                for item in current["recipient_grants"]
            ):
                raise VersionedApiError(403, "SHARE_RECIPIENT_REQUIRED", "This invitation is for a different email address.")

        role = await member_role()
        require_recipient(role, link)
        await activate_app_request_executor(session)
        link = await service.lock_link(session, link)
        role = await member_role()
        require_recipient(role, link)

        # Revalidate the exact stored placement before granting anything. A
        # moved/reused node is never silently redirected to a different path.
        navigation = (link.get("snapshot_payload") or {}).get("navigation") or {}
        target = CreateShareLinkCommand(part_id=link["part_id"],
            release_node_id=link["node_id"] if link["draft_id"] is None else None,
            draft_id=link["draft_id"], occurrence_path=link.get("origin_occurrence_path") or [],
            structure_mode=navigation.get("structure_mode", "live"),
            context_root_part_id=navigation.get("context_root_part_id"),
            context_release_node_id=navigation.get("context_release_node_id"),
            expires_at=link["expires_at"])
        await capture_share(session, link["org_id"], link["project_id"], target)
        inserted = None
        if role is None:
            await session.execute(text("select pg_advisory_xact_lock(hashtextextended(:key,0))"),
                                  {"key": f"guest-binding:{link['org_id']}:{link['id']}:{identity.user_id}"})
            previous_email = (await session.execute(text("""select accepted_email from public.project_guest_access
                where org_id=cast(:org as uuid) and share_link_id=cast(:link as uuid)
                  and user_id=cast(:user as uuid) for update"""),
                {**params, "link": str(link["id"])})).scalar_one_or_none()
            inserted = (await session.execute(text("""insert into public.project_guest_access
                (id,org_id,project_id,user_id,share_link_id,accepted_email)
                values (cast(:id as uuid),cast(:org as uuid),cast(:project as uuid),cast(:user as uuid),
                    cast(:link as uuid),:email)
                on conflict (org_id,share_link_id,user_id) do update
                set accepted_email=excluded.accepted_email
                where project_guest_access.accepted_email<>excluded.accepted_email returning id"""),
                {**params, "id": str(uuid4()), "project": str(link["project_id"]),
                 "link": str(link["id"]), "email": identity.email.strip().lower()})).scalar_one_or_none()
            if inserted is not None:
                # A fresh fact identity is needed for a binding changing A->B->A;
                # the link lock serializes it and an unchanged acceptance is a no-op.
                await append_security_audit_event(
                    session, org_id=link["org_id"], project_id=link["project_id"],
                    actor_user_id=identity.user_id, target_user_id=identity.user_id,
                    target_email=identity.email,
                    event_type="project_guest_accepted" if previous_email is None else "project_guest_binding_changed",
                    source_key=f"guest-binding:{inserted}:{uuid4()}", resource_type="project_guest", resource_id=inserted,
                    before_state={"accepted_email": previous_email} if previous_email else {},
                    after_state={"accepted_email": identity.email, "role_key": "org.guest", "expires_at": link["expires_at"]},
                )
        return {"expires_at": link["expires_at"], "org_id": link["org_id"], "project_id": link["project_id"],
            "part_id": target.part_id, "release_node_id": link["node_id"], "draft_id": target.draft_id,
            "occurrence_path": target.occurrence_path if role is not None else [], "structure_mode": target.structure_mode,
            "context_root_part_id": target.context_root_part_id if role is not None else (target.part_id if target.structure_mode == "historical" else None),
            "context_release_node_id": target.context_release_node_id if role is not None else (link["node_id"] if target.structure_mode == "historical" else None),
            "role_key": role or "org.guest", "already_accepted": role is not None or inserted is None}
