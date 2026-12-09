from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from typing import Any
from uuid import UUID


@dataclass
class ResolvedScope:
  project_id: UUID
  file_id: UUID | None = None
  file_version_id: UUID | None = None
  checkin_id: UUID | None = None
  review_session_id: UUID | None = None
  file_version_ids: list[UUID] = field(default_factory=list)
  checkin_ids: list[UUID] = field(default_factory=list)
  review_session_ids: list[UUID] = field(default_factory=list)

  @property
  def has_bounds(self) -> bool:
    return any([
      self.file_id,
      self.file_version_id,
      self.checkin_id,
      self.review_session_id,
    ])

  @property
  def has_file_version_bound(self) -> bool:
    return self.file_version_id is not None

  @property
  def has_file_only_bound(self) -> bool:
    return self.file_id is not None and self.file_version_id is None


@dataclass
class RawEvent:
  source_table: str
  source_row_id: UUID
  source_event_type: str
  event_at: datetime
  actor_user_id: UUID | None
  initiated_by_user_id: UUID | None
  file_id: UUID | None
  file_version_id: UUID | None
  checkin_id: UUID | None
  review_session_id: UUID | None
  thread_id: UUID | None
  annotation_id: UUID | None
  message_id: UUID | None
  summary: str | None
  body_excerpt: str | None
  event_sort: int
  metadata: dict[str, Any] = field(default_factory=dict)
  audit_event_id: UUID | None = None
  audit_actor_display_name: str | None = None
  audit_actor_project_role_key: str | None = None
  audit_actor_org_role_key: str | None = None
  audit_actor_kind: str | None = None
  audit_actor_org_id: UUID | None = None
  fallback_actor_context: dict[str, Any] | None = None


@dataclass
class DecisionSnapshot:
  id: UUID
  review_session_id: UUID
  outcome: str
  decision_note: str | None
  decided_by: UUID
  decided_at: datetime
  actor_context: dict[str, Any] | None
  unresolved_issue_snapshot: dict[str, Any] | None
  unresolved_issue_acknowledged: bool
  checkin_id: UUID | None


@dataclass
class ParticipantSnapshot:
  user_id: UUID | None
  email: str | None
  full_name: str | None
  actor_context: dict[str, Any] | None = None
  responsibility: str | None = None
  assigned_at: datetime | None = None
  assigned_by: UUID | None = None
  completed_at: datetime | None = None
  invite_id: UUID | None = None
  project_role: str | None = None
  review_participant_role: str | None = None
  status: str | None = None
  created_at: datetime | None = None
  expires_at: datetime | None = None
  accepted_at: datetime | None = None
  invited_by: UUID | None = None
  review_session_id: UUID | None = None
