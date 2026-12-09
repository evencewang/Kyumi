"""Pin creation and reads bounded to frozen share occurrences and exact file versions."""
from __future__ import annotations

import json
from uuid import UUID, uuid5

from sqlalchemy import text

from app.api.contracts import VersionedApiError
from app.schemas.collaboration import AnnotationProjection
from app.services.collaboration_catalog import RepositoryCollaborationService
from app.services.issue_events import append_issue_changed
from app.services.share_access import unavailable


async def load_shared_pins(session, link):
    rows = (await session.execute(text("""select a.id,a.thread_id,a.file_version_id,a.created_by,
        a.page_number,a.shape::text as shape,a.x_percent,a.y_percent,a.geometry,a.severity,a.created_at,a.updated_at
        from public.annotations a join public.threads t on t.org_id=a.org_id and t.id=a.thread_id
        where a.org_id=cast(:org as uuid) and t.project_id=cast(:project as uuid) and t.archived_at is null
          and (a.shape='pin_3d' or (a.shape='pin' and a.severity is not null))
          and exists (select 1 from public.node_snapshot_share_files f where f.org_id=a.org_id
            and f.share_link_id=cast(:link as uuid) and f.file_version_id=a.file_version_id)
          and (exists (select 1 from public.node_snapshot_share_nodes n where n.org_id=t.org_id
            and n.share_link_id=cast(:link as uuid) and n.part_id=t.part_id and n.release_node_id=t.release_node_id)
            or (t.part_id=cast(:part as uuid) and t.release_node_id=cast(:release as uuid)))
        order by a.created_at,a.id"""), {"org": str(link["org_id"]), "project": str(link["project_id"]),
        "link": str(link["id"]), "part": str(link["part_id"]), "release": str(link["node_id"])})).mappings().all()
    result = {}
    for row in rows:
        result.setdefault(str(row["thread_id"]), []).append(AnnotationProjection.model_validate(dict(row)).model_dump(mode="json"))
    return result


def frozen_pin_target(link, command):
    occurrence = next((row for row in (link.get("snapshot_payload") or {}).get("occurrences", [])
                       if str(row["id"]) == str(command.occurrence_id)), None)
    if occurrence is None:
        raise unavailable()
    file = next((row for row in occurrence.get("files", [])
                 if str(row["file_version_id"]) == str(command.file_version_id)), None)
    if file is None or file["slot"] not in {"model", "drawing"}:
        raise unavailable()
    return occurrence, file["slot"]


async def create_share_pin(service, command, identity):
    async with service.share_transaction(command.capability, identity, command.visitor_token, "comment", True) as (session, link, access):
        occurrence, target = frozen_pin_target(link, command)
        placement = RepositoryCollaborationService._pin_placement(target, command.position)
        # Idempotency is link + verified author scoped, including email-only guests.
        author = str(access.identity.user_id or access.identity.email)
        issue_id = uuid5(UUID(str(link["id"])), f"share-pin:{author}:{command.client_id}")
        await session.execute(text("select pg_advisory_xact_lock(hashtextextended(:key,0))"), {"key": f"share-pin:{issue_id}"})
        existing = (await session.execute(text("""select t.id,t.part_id,t.release_node_id,t.title,t.body,t.thread_type::text as kind,
            t.severity,a.file_version_id,a.shape::text as shape,a.page_number,a.x_percent,a.y_percent,a.geometry
            from public.threads t join public.annotations a on a.org_id=t.org_id and a.thread_id=t.id
            where t.org_id=cast(:org as uuid) and t.id=cast(:issue as uuid)"""),
            {"org": str(link["org_id"]), "issue": str(issue_id)})).mappings().one_or_none()
        if existing:
            expected = {"part_id": UUID(occurrence["part_id"]), "release_node_id": UUID(occurrence["release_node_id"]),
                "title": command.title, "body": command.body, "kind": command.kind, "severity": command.severity,
                "file_version_id": command.file_version_id, **placement}
            if any(existing[key] != value for key, value in expected.items()):
                raise VersionedApiError(409, "IDEMPOTENCY_CONFLICT", "This pin identifier was used for another request.")
        else:
            visitor_id = await service._visitor(session, link, access)
            params = {"org": str(link["org_id"]), "project": str(link["project_id"]),
                "issue": str(issue_id), "part": occurrence["part_id"], "release": occurrence["release_node_id"],
                "file": str(command.file_version_id), "user": str(access.identity.user_id) if access.is_member else None,
                "visitor": str(visitor_id) if visitor_id else None, "name": access.identity.display_name,
                "title": command.title, "body": command.body, "kind": command.kind, "severity": command.severity,
                "draft": bool(occurrence.get("draft_id"))}
            await session.execute(text("""insert into public.threads
                (id,org_id,project_id,part_id,release_node_id,file_version_id,pinned_file_version_id,created_by,
                 visitor_id,author_display_name,title,body,thread_type,severity)
                values (cast(:issue as uuid),cast(:org as uuid),cast(:project as uuid),cast(:part as uuid),cast(:release as uuid),
                  case when :draft then null else cast(:file as uuid) end,
                  case when :draft then cast(:file as uuid) else null end,
                  cast(:user as uuid),cast(:visitor as uuid),:name,:title,:body,cast(:kind as thread_type),:severity)"""), params)
            await session.execute(text("""insert into public.annotations
                (id,org_id,thread_id,file_version_id,created_by,visitor_id,author_display_name,shape,page_number,
                 x_percent,y_percent,geometry,severity,draft_label)
                values (cast(:annotation as uuid),cast(:org as uuid),cast(:issue as uuid),cast(:file as uuid),
                  cast(:user as uuid),cast(:visitor as uuid),:name,cast(:shape as annotation_shape),:page_number,
                  :x_percent,:y_percent,cast(:geometry as jsonb),:severity,:draft_label)"""),
                {**params, **placement, "annotation": str(uuid5(issue_id, "pin")),
                 "geometry": json.dumps(placement["geometry"], allow_nan=False),
                 "draft_label": "Shared draft" if occurrence.get("draft_id") else None})
            await append_issue_changed(session, org_id=link["org_id"], project_id=link["project_id"],
                part_id=UUID(occurrence["part_id"]), release_node_id=UUID(occurrence["release_node_id"]), thread_id=issue_id,
                kind="raised", actor_user_id=access.identity.user_id if access.is_member else None, operation_id=issue_id)
        issues = await service.issues(session, link)
        return next(row for row in issues if str(row["id"]) == str(issue_id))
