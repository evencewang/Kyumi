from __future__ import annotations

from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


ReviewStatus = Literal["draft", "open", "in_review", "closed"]
ReviewDecisionOutcome = Literal[
    "accepted",
    "modifications_requested",
    "rejected",
]
CheckinFileRole = Literal["drawing", "model"]
MilestoneStatus = Literal["completed", "active", "upcoming"]
SubMilestoneStatus = Literal["completed", "in_progress", "upcoming"]
ParticipantKind = Literal["internal", "external"]
ParticipantRole = Literal["reviewer", "watcher"]
CandidateSource = Literal[
    "org_derived",
    "explicit_grant",
]


class _RequestModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class _ProjectionModel(BaseModel):
    # Projection wrappers may add backwards-compatible fields between frontend
    # releases. Keep those fields in serialized API responses instead of silently
    # discarding them at the FastAPI response-model boundary.
    model_config = ConfigDict(extra="allow")


class CompleteReviewerCommand(_RequestModel):
    """The current completion transition has no user-authored payload."""


class FinalizeDecisionCommand(_RequestModel):
    outcome: ReviewDecisionOutcome
    decision_note: str = Field(min_length=1, max_length=12_000)
    unresolved_issue_acknowledged: bool = False


class SetMilestoneCheckCommand(_RequestModel):
    completed: bool


class UserProjection(_ProjectionModel):
    id: UUID
    email: str
    full_name: str
    avatar_url: str | None = None
    created_at: datetime | None = None


class ReviewUnresolvedIssueSnapshot(_ProjectionModel):
    total: int = 0
    by_status: dict[str, int] = Field(default_factory=dict)
    by_priority: dict[str, int] = Field(default_factory=dict)
    by_status_priority: list[dict[str, Any]] = Field(default_factory=list)


class ReviewDecisionProjection(_ProjectionModel):
    id: UUID
    review_session_id: UUID
    project_id: UUID
    checkin_id: UUID | None = None
    decided_by: UUID | None = None
    decided_at: datetime
    outcome: ReviewDecisionOutcome
    decision_note: str
    unresolved_issue_snapshot: ReviewUnresolvedIssueSnapshot
    unresolved_issue_acknowledged: bool
    created_at: datetime
    updated_at: datetime
    decided_by_user: UserProjection | None = None


class ReviewCompletionSummary(_ProjectionModel):
    incomplete_reviewer_count: int = Field(ge=0)
    all_reviewers_complete: bool


class ReviewProjection(_ProjectionModel):
    id: UUID
    project_id: UUID
    checkin_id: UUID | None = None
    title: str | None = None
    session_type: str
    status: ReviewStatus
    created_by: UUID | None = None
    requested_at: datetime
    due_at: datetime | None = None
    context_note: str | None = None
    engineering_context: dict[str, Any] | None = None
    closed_at: datetime | None = None
    created_at: datetime
    updated_at: datetime
    assignees: list[UserProjection] = Field(default_factory=list)
    reviewers: list[UserProjection] = Field(default_factory=list)
    watchers: list[UserProjection] = Field(default_factory=list)
    decision: ReviewDecisionProjection | None = None
    completion_summary: ReviewCompletionSummary | None = None
    feedback_count: int = Field(default=0, ge=0)


class ReviewPage(_ProjectionModel):
    items: list[ReviewProjection]
    next_cursor: str | None = None


class ReviewParticipantEntry(_ProjectionModel):
    user_id: UUID
    email: str
    full_name: str
    avatar_url: str | None = None
    created_at: datetime | None = None
    kind: ParticipantKind | None = None
    role_key: str | None = None
    effective_project_role_key: str | None = None
    explicit_project_role_key: str | None = None
    org_role_key: str | None = None
    project_role_source: CandidateSource | None = None
    assigned_at: datetime | None = None
    completed_at: datetime | None = None


class ReviewWorkspaceParticipants(_ProjectionModel):
    requester: UserProjection | None = None
    reviewers: list[ReviewParticipantEntry] = Field(default_factory=list)
    watchers: list[ReviewParticipantEntry] = Field(default_factory=list)


class ReviewWorkspaceCapabilities(_ProjectionModel):
    review_role: str
    project_role_key: str | None = None
    project_kind: ParticipantKind | None = None
    project_role_source: CandidateSource | None = None
    project_permissions: list[str] = Field(default_factory=list)
    can_add_feedback: bool
    can_complete_review: bool
    can_manage_review: bool
    can_finalize_decision: bool
    read_only_reason: str | None = None
    decision_owner_reason: str | None = None


class ReviewFeedbackProjection(_ProjectionModel):
    threads: list[dict[str, Any]] = Field(default_factory=list)


class ReviewCheckinProjection(_ProjectionModel):
    id: UUID
    node_id: UUID
    part_id: UUID
    seq: int
    checked_in_by: UUID
    checked_in_at: datetime
    note: str

    proposed_part_number: str | None = None
    composite_hash: str


class ReviewWorkspaceProjection(_ProjectionModel):
    session: ReviewProjection
    project: dict[str, Any]
    checkin: ReviewCheckinProjection | None = None
    package_files: list[dict[str, Any]] = Field(default_factory=list)
    participants: ReviewWorkspaceParticipants
    capabilities: ReviewWorkspaceCapabilities
    decision: ReviewDecisionProjection | None = None
    unresolved_issue_snapshot: ReviewUnresolvedIssueSnapshot | None = None
    completion_summary: ReviewCompletionSummary | None = None
    feedback: ReviewFeedbackProjection | None = None


class MilestoneCheckProjection(_ProjectionModel):
    id: UUID
    sub_milestone_id: UUID
    label: str
    completed: bool


class SubMilestoneProjection(_ProjectionModel):
    id: UUID
    milestone_id: UUID
    code: str
    label: str
    status: SubMilestoneStatus
    started: str | None = None
    target: str | None = None
    owner: str | None = None
    checks: list[MilestoneCheckProjection] = Field(default_factory=list)


class MilestoneProjection(_ProjectionModel):
    id: UUID
    project_id: UUID
    code: str
    label: str
    status: MilestoneStatus
    sort_order: int
    sub_milestones: list[SubMilestoneProjection] = Field(default_factory=list)


class ReviewConfigurationProjection(_ProjectionModel):
    project_id: UUID
    milestones: list[MilestoneProjection] = Field(default_factory=list)
    etag: str
