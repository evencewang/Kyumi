from __future__ import annotations

from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.reports import ReportRunRow


_CAPTURE_PROJECT_TIMELINE_INPUTS = text(
    """
    select
      transaction_timestamp() as captured_at,
      jsonb_build_object(
        'project', jsonb_build_object(
          'id', project.id,
          'updated_at', project.updated_at
        ),
        'files', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', file_row.id,
            'current_version_id', file_row.current_version_id,
            'updated_at', file_row.updated_at,
            'deleted_at', file_row.deleted_at
          ) order by file_row.id)
          from public.files as file_row
          where file_row.org_id = project.org_id
            and file_row.project_id = project.id
        ), '[]'::jsonb),
        'file_versions', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', version_row.id,
            'file_id', version_row.file_id,
            'version_number', version_row.version_number,
            'created_at', version_row.created_at
          ) order by version_row.file_id, version_row.version_number, version_row.id)
          from public.file_versions as version_row
          join public.files as file_row
            on file_row.org_id = version_row.org_id
           and file_row.id = version_row.file_id
          where version_row.org_id = project.org_id
            and file_row.project_id = project.id
        ), '[]'::jsonb),
        'checkins', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', checkin_row.id,
            'node_id', checkin_row.node_id,
            'seq', checkin_row.seq,
            'checked_in_at', checkin_row.checked_in_at,
            'composite_hash', checkin_row.composite_hash
          ) order by checkin_row.id)
          from public.checkins as checkin_row
          join public.nodes as node_row
            on node_row.org_id = checkin_row.org_id
           and node_row.id = checkin_row.node_id
          join public.parts as part_row
            on part_row.org_id = node_row.org_id
           and part_row.id = node_row.part_id
          where checkin_row.org_id = project.org_id
            and part_row.project_id = project.id
        ), '[]'::jsonb),
        'checkin_files', coalesce((
          select jsonb_agg(jsonb_build_object(
            'checkin_id', item.checkin_id,
            'file_version_id', item.file_version_id,
            'role', item.role
          ) order by item.checkin_id, item.file_version_id)
          from public.checkin_files as item
          join public.checkins as checkin_row
            on checkin_row.org_id = item.org_id
           and checkin_row.id = item.checkin_id
          join public.nodes as node_row
            on node_row.org_id = checkin_row.org_id
           and node_row.id = checkin_row.node_id
          join public.parts as part_row
            on part_row.org_id = node_row.org_id
           and part_row.id = node_row.part_id
          where item.org_id = project.org_id
            and part_row.project_id = project.id
        ), '[]'::jsonb),
        'review_sessions', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', review_row.id,
            'checkin_id', review_row.checkin_id,
            'status', review_row.status,
            'updated_at', review_row.updated_at
          ) order by review_row.id)
          from public.review_sessions as review_row
          where review_row.org_id = project.org_id
            and review_row.project_id = project.id
        ), '[]'::jsonb),
        'review_session_assignees', coalesce((
          select jsonb_agg(jsonb_build_object(
            'session_id', assignee.session_id,
            'user_id', assignee.user_id,
            'assigned_at', assignee.assigned_at,
            'completed_at', assignee.completed_at
          ) order by assignee.session_id, assignee.user_id)
          from public.review_session_assignees as assignee
          join public.review_sessions as review_row
            on review_row.org_id = assignee.org_id
           and review_row.id = assignee.session_id
          where assignee.org_id = project.org_id
            and review_row.project_id = project.id
        ), '[]'::jsonb),
        'review_decisions', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', decision.id,
            'review_session_id', decision.review_session_id,
            'decided_at', decision.decided_at,
            'updated_at', decision.updated_at
          ) order by decision.id)
          from public.review_decisions as decision
          join public.review_sessions as review_row
            on review_row.org_id = decision.org_id
           and review_row.id = decision.review_session_id
          where decision.org_id = project.org_id
            and review_row.project_id = project.id
        ), '[]'::jsonb),
        'threads', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', thread_row.id,
            'review_session_id', thread_row.review_session_id,
            'file_version_id', thread_row.file_version_id,
            'status', thread_row.status,
            'updated_at', thread_row.updated_at
          ) order by thread_row.id)
          from public.threads as thread_row
          where thread_row.org_id = project.org_id
            and thread_row.project_id = project.id
        ), '[]'::jsonb),
        'thread_messages', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', message.id,
            'thread_id', message.thread_id,
            'updated_at', message.updated_at
          ) order by message.id)
          from public.thread_messages as message
          join public.threads as thread_row
            on thread_row.org_id = message.org_id
           and thread_row.id = message.thread_id
          where message.org_id = project.org_id
            and thread_row.project_id = project.id
        ), '[]'::jsonb),
        'annotations', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', annotation.id,
            'thread_id', annotation.thread_id,
            'file_version_id', annotation.file_version_id,
            'updated_at', annotation.updated_at
          ) order by annotation.id)
          from public.annotations as annotation
          join public.threads as thread_row
            on thread_row.org_id = annotation.org_id
           and thread_row.id = annotation.thread_id
          where annotation.org_id = project.org_id
            and thread_row.project_id = project.id
        ), '[]'::jsonb),
        'milestones', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', milestone.id,
            'status', milestone.status,
            'sort_order', milestone.sort_order
          ) order by milestone.sort_order, milestone.id)
          from public.milestones as milestone
          where milestone.org_id = project.org_id
            and milestone.project_id = project.id
        ), '[]'::jsonb),
        'sub_milestones', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', sub_milestone.id,
            'milestone_id', sub_milestone.milestone_id,
            'status', sub_milestone.status,
            'target', sub_milestone.target,
            'started', sub_milestone.started
          ) order by sub_milestone.id)
          from public.sub_milestones as sub_milestone
          join public.milestones as milestone
            on milestone.org_id = sub_milestone.org_id
           and milestone.id = sub_milestone.milestone_id
          where sub_milestone.org_id = project.org_id
            and milestone.project_id = project.id
        ), '[]'::jsonb),
        'project_audit_events', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', event.id,
            'event_at', event.event_at,
            'recorded_at', event.recorded_at
          ) order by event.id)
          from public.project_audit_events as event
          where event.org_id = project.org_id
            and event.project_id = project.id
        ), '[]'::jsonb)
      ) as input_set
    from public.projects as project
    where project.org_id = cast(:organization_id as uuid)
      and project.id = cast(:project_id as uuid)
    """
)


class ReportRepository:
    """Tenant-scoped report request and immutable input persistence."""

    @staticmethod
    async def report(
        session: AsyncSession,
        organization_id: UUID,
        report_run_id: UUID,
    ) -> ReportRunRow | None:
        return (
            await session.execute(
                select(ReportRunRow).where(
                    ReportRunRow.org_id == organization_id,
                    ReportRunRow.id == report_run_id,
                )
            )
        ).scalar_one_or_none()

    @staticmethod
    async def latest_project_timeline(
        session: AsyncSession,
        organization_id: UUID,
        project_id: UUID,
        *,
        succeeded_only: bool,
    ) -> ReportRunRow | None:
        statement = select(ReportRunRow).where(
            ReportRunRow.org_id == organization_id,
            ReportRunRow.project_id == project_id,
            ReportRunRow.report_type == "project_timeline",
        )
        if succeeded_only:
            statement = statement.where(ReportRunRow.status == "succeeded")
        return (
            await session.execute(
                statement.order_by(
                    ReportRunRow.created_at.desc(), ReportRunRow.id.desc()
                ).limit(1)
            )
        ).scalar_one_or_none()

    @staticmethod
    async def lock_idempotency(
        session: AsyncSession,
        actor_user_id: UUID,
        idempotency_key: UUID,
    ) -> None:
        await session.execute(
            text("select pg_advisory_xact_lock(hashtextextended(:key, 2301))"),
            {"key": f"report:{actor_user_id}:{idempotency_key}"},
        )

    @staticmethod
    async def idempotent_request(
        session: AsyncSession,
        actor_user_id: UUID,
        idempotency_key: UUID,
    ) -> ReportRunRow | None:
        return (
            await session.execute(
                select(ReportRunRow).where(
                    ReportRunRow.requested_by_user_id == actor_user_id,
                    ReportRunRow.idempotency_key == idempotency_key,
                )
            )
        ).scalar_one_or_none()

    @staticmethod
    async def capture_project_timeline_inputs(
        session: AsyncSession,
        organization_id: UUID,
        project_id: UUID,
    ) -> tuple[datetime, dict[str, Any]]:
        row = (
            await session.execute(
                _CAPTURE_PROJECT_TIMELINE_INPUTS,
                {
                    "organization_id": str(organization_id),
                    "project_id": str(project_id),
                },
            )
        ).mappings().one()
        return row["captured_at"], dict(row["input_set"])

    @staticmethod
    async def add(session: AsyncSession, report: ReportRunRow) -> ReportRunRow:
        session.add(report)
        await session.flush()
        return report
