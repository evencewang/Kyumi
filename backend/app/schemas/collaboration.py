from __future__ import annotations

from datetime import date, datetime
from typing import Annotated, Any, Literal, TypeAlias
from uuid import UUID

from pydantic import (
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    ValidationInfo,
    field_validator,
    model_validator,
)
from pydantic.json_schema import SkipJsonSchema
from pydantic_core import PydanticCustomError

from app.schemas.drafts import _always_sent


# An Issue's kind on the wire (R120; contract section 2.2): the
# `thread_type` column.
ThreadType: TypeAlias = Literal["question", "finding", "blocker", "note"]
# The values a row the ground migration did not reach may still hold, read
# as one of the four as the migration mapped the rows (21-issues-tasks G3
# dropped them from every input).
_LEGACY_KINDS: dict[str, ThreadType] = {
    "issue": "finding",
    "signoff_request": "blocker",
    "design_question": "question",
}


def issue_kind(value: str) -> ThreadType:
    """A stored or sent kind as one of the four: a legacy value maps as the
    ground migration mapped the rows, anything else unknown reads note."""

    if value in ("question", "finding", "blocker", "note"):
        return value  # type: ignore[return-value]
    return _LEGACY_KINDS.get(value, "note")
ThreadStatus: TypeAlias = Literal["open", "in_progress", "resolved", "closed"]
ThreadBucket: TypeAlias = Literal["open", "closed", "archived"]
# `older_revision` (cad-lab-port-v2 3.11b; Z1b A): with an exact viewer file, the revision's Issues whose
# pin sits on an older revision's model of the part rather than on this file. `on_drawing` (3.11e;
# 47.4 PK5, 49 8A): the 3D list's "On 2D" row, the revision's Issues whose pin sits on this revision's
# drawing instead; a revision's 3D read only, and `unpinned` leaves them out.
IssuePinScope: TypeAlias = Literal["all", "pinned", "unpinned", "older_revision", "on_drawing"]
IssueSort: TypeAlias = Literal["default", "newest", "oldest", "severity"]
PinDimension: TypeAlias = Literal["2d", "3d"]
MessageType: TypeAlias = Literal["comment", "system", "decision"]
IssuePriority: TypeAlias = Literal["low", "medium", "high", "critical"]
# A pin's severity: Critical, Major, Minor (R168).
PinSeverity: TypeAlias = Literal["crit", "maj", "min"]
AnnotationCategory: TypeAlias = Literal[
    "tolerance",
    "material",
    "surface",
    "geometry",
    "assembly",
    "structural",
    "electrical",
    "cost",
    "general",
]
AnnotationShape: TypeAlias = Literal[
    "pin",
    "arrow",
    "rect",
    "circle",
    "freehand",
    "text",
    "gdt",
    "pin_3d",
]


# The project issue list's page (`thread_limit`). The ruling's 50 and 200 wait
# until the app's callers page; until then a page holds what one read held.
ISSUE_PAGE_DEFAULT = 500
ISSUE_PAGE_MAX = 500


class CollaborationModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class UserProjection(CollaborationModel):
    id: UUID
    email: str
    full_name: str
    avatar_url: str | None = None
    created_at: datetime | None = None
    project_role_key: str | None = None
    organization_role_key: str | None = None


class MentionProjection(CollaborationModel):
    """A person an Issue or a comment names, whether or not they have opened
    it: the person list, not the Queue state. The name follows the null rule."""

    user_id: UUID
    name: str | None


class ParticipantProjection(CollaborationModel):
    """Someone who commented on an Issue (the limits report ruling): a
    member, by user id, with their profile's name (null rule) and avatar; or
    a guest (31-share), `user_id` null, the name they wrote under, read
    "Name · Visitor"."""

    model_config = ConfigDict(extra="forbid", json_schema_extra=_always_sent("avatar_url"))

    kind: Literal["member", "visitor"]
    user_id: UUID | None
    name: str | None
    avatar_url: str | None = None


class SeverityActivity(CollaborationModel):
    type: Literal["issue_severity_changed"]
    previous: PinSeverity | None = Field(alias="from")
    to: PinSeverity


class MessageProjection(CollaborationModel):
    model_config = ConfigDict(
        extra="forbid", json_schema_extra=_always_sent("edited_at", "mentions")
    )

    id: UUID
    thread_id: UUID
    author_id: UUID | None = None
    body: str
    message_type: MessageType
    activity: SeverityActivity | None
    created_at: datetime
    updated_at: datetime
    author: UserProjection | None = None
    attachments: list[AttachmentMetadata] = Field(default_factory=list)
    # When its author last changed the text, for "· edited" (R174).
    edited_at: datetime | None = None
    # The people the comment names, each with a mention row (R122); an edit
    # sends the whole list again.
    mentions: list[MentionProjection] = Field(default_factory=list)


class AnnotationProjection(CollaborationModel):
    model_config = ConfigDict(extra="forbid", json_schema_extra=_always_sent("severity"))

    id: UUID
    thread_id: UUID
    file_version_id: UUID
    created_by: UUID | None = None
    page_number: int
    shape: AnnotationShape
    x_percent: float | None = None
    y_percent: float | None = None
    geometry: dict[str, Any] = Field(default_factory=dict)
    # A pin's severity (R168); null on any other annotation.
    severity: PinSeverity | None = None
    created_at: datetime
    updated_at: datetime


class DfmDetailProjection(CollaborationModel):
    thread_id: UUID
    category: AnnotationCategory
    location_label: str
    pin_number: int | None = None
    workflow_status: ThreadStatus
    priority: IssuePriority
    tags: list[str] = Field(default_factory=list)
    created_at: datetime
    updated_at: datetime


class AttachmentMetadata(CollaborationModel):
    attachment_id: UUID
    thread_id: UUID
    message_id: UUID | None = None
    file_name: str
    content_type: str
    size_bytes: int = Field(ge=0)
    uploaded_by: UUID | None = None
    created_at: datetime
    ready_at: datetime | None = None
    state: Literal["ready"] = "ready"


class ThreadCounts(CollaborationModel):
    """Status buckets after authorization, exact scope and all non-status filters.

    Computed before any bucket filtering, so the counts describe the whole
    matching scope no matter which bucket the caller requested.
    """

    open: int = Field(ge=0)
    closed: int = Field(ge=0)
    archived: int = Field(ge=0)


class IssueListFilters(CollaborationModel):
    """Shared non-status predicates for page rows and matching bucket counts."""

    pin_scope: IssuePinScope = "all"
    kinds: tuple[ThreadType, ...] = ()
    severities: tuple[PinSeverity, ...] = ()
    title_query: str = ""
    sort: IssueSort = "default"
    dimension: PinDimension | None = None
    exact_pin_file: bool = False


TaskType: TypeAlias = Literal["investigate", "change", "verify"]
TaskState: TypeAlias = Literal["open", "completed", "scrapped"]
# Why a task was scrapped, for "Scrapped · owner removed" and its siblings.
ScrapReason: TypeAlias = Literal["scrapped", "issue_closed", "issue_archived", "owner_removed"]
VerifyResult: TypeAlias = Literal["pass", "pass_with_conditions", "fail"]

# What each type carries (R60, R124; prototype `saveNewTask`, `completeTask`,
# `reopenTask`). A create and a PATCH take the keys a person writes: an
# Investigate's question is its title; a Verify's result, value and
# conditions are written by its completion alone and cleared by a reopen, and
# an Investigate's `previous_finding` by the reopen alone (21-issues-tasks G3
# fix, item 5). A task has no files (R173) and no checklist.
TASK_FIELDS: dict[str, frozenset[str]] = {
    "investigate": frozenset({"know", "finding"}),
    "change": frozenset({"before", "after", "why", "parts"}),
    "verify": frozenset({"test", "criteria"}),
}
# Every key a task of each type serves, those its completion and its reopen
# write included.
TASK_FIELDS_SERVED_KEYS: dict[str, frozenset[str]] = {
    "investigate": frozenset({"know", "finding", "previous_finding"}),
    "change": TASK_FIELDS["change"],
    "verify": frozenset({"test", "criteria", "result", "value", "conditions"}),
}
_TASK_FIELDS_NOTE = (
    "The keys a person writes, of the task's own type: investigate know, finding; "
    "change before, after, why, parts; verify test, criteria. A key sent null is "
    "cleared, one left out is kept; a key of another type is 422. A Verify's result, "
    "value and conditions are written by its completion, an Investigate's "
    "previous_finding by its reopen."
)


class InvestigateFields(CollaborationModel):
    know: str | None = Field(default=None, max_length=2_000)
    finding: str | None = Field(default=None, max_length=2_000)


class ChangeFields(CollaborationModel):
    before: str | None = Field(default=None, max_length=2_000)
    after: str | None = Field(default=None, max_length=2_000)
    why: str | None = Field(default=None, max_length=2_000)
    parts: str | None = Field(default=None, max_length=2_000)


class VerifyFields(CollaborationModel):
    test: str | None = Field(default=None, max_length=2_000)
    criteria: str | None = Field(default=None, max_length=2_000)


TaskFieldsInput: TypeAlias = InvestigateFields | ChangeFields | VerifyFields


class InvestigateTaskFields(CollaborationModel):
    """An Investigate's fields as served: every key, null when empty; the
    finding a reopen set aside is `previous_finding`."""

    model_config = ConfigDict(
        extra="forbid",
        json_schema_extra=_always_sent("type", *sorted(TASK_FIELDS_SERVED_KEYS["investigate"])),
    )

    type: Literal["investigate"] = "investigate"
    know: str | None = None
    finding: str | None = None
    previous_finding: str | None = None


class ChangeTaskFields(CollaborationModel):
    """A Change's fields as served: every key, null when empty."""

    model_config = ConfigDict(
        extra="forbid",
        json_schema_extra=_always_sent("type", *sorted(TASK_FIELDS_SERVED_KEYS["change"])),
    )

    type: Literal["change"] = "change"
    before: str | None = None
    after: str | None = None
    why: str | None = None
    parts: str | None = None


class VerifyTaskFields(CollaborationModel):
    """A Verify's fields as served: every key, null when empty; `result`,
    `value` and `conditions` only while it stands completed."""

    model_config = ConfigDict(
        extra="forbid",
        json_schema_extra=_always_sent("type", *sorted(TASK_FIELDS_SERVED_KEYS["verify"])),
    )

    type: Literal["verify"] = "verify"
    test: str | None = None
    criteria: str | None = None
    result: VerifyResult | None = None
    value: str | None = None
    conditions: str | None = None


# Tagged by the task's type, so a client narrows `fields` on `fields.type`.
TaskFieldsServed: TypeAlias = Annotated[
    InvestigateTaskFields | ChangeTaskFields | VerifyTaskFields,
    Field(discriminator="type"),
]

TASK_FIELDS_SERVED: dict[str, type[CollaborationModel]] = {
    "investigate": InvestigateTaskFields,
    "change": ChangeTaskFields,
    "verify": VerifyTaskFields,
}


def sent_task_fields(task_type: str, fields: TaskFieldsInput | None) -> dict[str, Any]:
    """The keys a create or PATCH sent, refused when one is another type's."""

    if fields is None:
        return {}
    sent = fields.model_dump(include=fields.model_fields_set)
    stray = set(sent) - TASK_FIELDS[task_type]
    if stray:
        raise ValueError(f"A {task_type} task has no {', '.join(sorted(stray))}.")
    return sent


class TaskProjection(CollaborationModel):
    """A task under an Issue, with each person's name under the null rule (a
    blank name reads null, "Someone" in the app)."""

    id: UUID
    thread_id: UUID
    type: TaskType
    title: str
    owner_id: UUID
    owner_name: str | None
    due: date | None
    state: TaskState
    # The type's fields, tagged with the same `type`; the scrap reason is
    # served on its own.
    fields: TaskFieldsServed
    scrap_reason: ScrapReason | None
    made_by: UUID
    made_by_name: str | None
    made_at: datetime
    done_by: UUID | None
    done_by_name: str | None
    done_at: datetime | None
    reopened_by: UUID | None
    reopened_by_name: str | None
    reopened_at: datetime | None


class TaskCounts(CollaborationModel):
    model_config = ConfigDict(
        extra="forbid", json_schema_extra=_always_sent("open", "completed", "scrapped")
    )

    open: int = 0
    completed: int = 0
    scrapped: int = 0


class NewTask(CollaborationModel):
    """A task as it is made: under an Issue, or born with one (R124)."""

    type: TaskType
    title: str = Field(min_length=1, max_length=200)
    # An org member (R124); a guest or anyone else is refused 422.
    owner_id: UUID
    due: date | None = None
    fields: TaskFieldsInput | None = Field(default=None, description=_TASK_FIELDS_NOTE)

    @field_validator("title")
    @classmethod
    def trimmed(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("title must not be blank")
        return value

    @model_validator(mode="after")
    def fields_of_its_type(self) -> NewTask:
        sent_task_fields(self.type, self.fields)
        return self


class UpdateTaskCommand(CollaborationModel):
    """An open task's title, owner, due date or fields; a field sent null is
    cleared, one left out is kept. The type never changes."""

    title: str | None = Field(default=None, min_length=1, max_length=200)
    owner_id: UUID | None = None
    due: date | None = None
    fields: TaskFieldsInput | None = Field(default=None, description=_TASK_FIELDS_NOTE)

    @model_validator(mode="after")
    def something(self) -> UpdateTaskCommand:
        if not self.model_fields_set:
            raise ValueError("At least one task field must be updated.")
        if "owner_id" in self.model_fields_set and self.owner_id is None:
            raise ValueError("A task always has an owner.")
        if "title" in self.model_fields_set and (self.title is None or not self.title.strip()):
            raise ValueError("title must not be blank")
        return self


class CompleteTaskCommand(CollaborationModel):
    """A Verify completes with its result, a value and, for a pass with
    conditions, the conditions; an Investigate with its finding or nothing;
    a Change with nothing (prototype `completeTask`, `taskAskArmed`)."""

    result: VerifyResult | None = None
    value: str | None = Field(default=None, max_length=2_000)
    conditions: str | None = Field(default=None, max_length=2_000)
    finding: str | None = Field(default=None, max_length=2_000)


class ReopenTaskCommand(CollaborationModel):
    """A new owner, needed only when the task's owner has left the org."""

    owner_id: UUID | None = None


class MarkReadCommand(CollaborationModel):
    """The caller opened this Issue (R123, R171)."""

    thread_id: UUID


class ReadProjection(CollaborationModel):
    thread_id: UUID
    last_read_at: datetime
    # How many of the caller's unopened mentions on it the read cleared.
    mentions_cleared: int = Field(ge=0)


class ThreadProjection(CollaborationModel):
    model_config = ConfigDict(
        extra="forbid",
        json_schema_extra=_always_sent(
            "release_node_id",
            "from_release_node_id",
            "draft_label",
            "born_as_task",
            "author_display_name",
            "outcome",
            "reopened",
            "carry",
            "tasks",
            "task_counts",
            "next_due",
            "pin_severity",
            "pinned_file_version_id",
            "unread",
            "mentions",
            "resolved_by_name",
            "resolved_at",
            "from_revision",
            "pin_draft_label",
            "pin_target",
            "message_count",
            "participants",
            "participant_count",
            "body_edited_at",
            "body_edited_by",
            "body_editor_display_name",
        ),
    )

    id: UUID
    project_id: UUID | None
    quick_review_item_id: UUID | None = None
    review_session_id: UUID | None = None
    file_version_id: UUID | None = None
    part_id: UUID | None = None
    checkin_id: UUID | None = None
    created_by: UUID | None = None
    thread_type: ThreadType
    title: str
    body: str
    status: ThreadStatus
    resolved_by: UUID | None = None
    # Who closed it, for the dimmed "Closed by Dana K · Tue" line (null rule).
    resolved_by_name: str | None = None
    resolved_at: datetime | None = None
    archived_at: datetime | None = None
    archived_by: UUID | None = None
    archived_by_user: UserProjection | None = None
    created_at: datetime
    updated_at: datetime
    author: UserProjection | None = None
    # Who last changed the description text, and when, for the first post's
    # "Edited by Dana K · 2m" (else "Posted by"): only a description change
    # sets them, never creation or a title, kind or severity edit. The
    # editor's id, as `created_by`, and their real-name snapshot at edit
    # time, null when they had none. All null on legacy rows.
    body_edited_at: datetime | None = None
    body_edited_by: UUID | None = None
    body_editor_display_name: str | None = None
    # The revision the Issue belongs to, and the one it left when carried
    # forward (R38, R189); null on a Quick Review item's comment.
    release_node_id: UUID | None = None
    from_release_node_id: UUID | None = None
    # The number behind `from_release_node_id`, for the "from Rev 2" slot.
    from_revision: int | None = None
    # A send back's Blocker: the draft it came from, and it opens on its Tasks
    # (R36; prototype `commitDecision`).
    draft_label: str | None = None
    born_as_task: bool = False
    # The name an author outside the org wrote under: "Kyumi" on a removed
    # approver's Blocker (R238), a guest's name (R230).
    author_display_name: str | None = None
    # How it ended (R121); a reopened Issue keeps it, with `resolved_by` and
    # `resolved_at`, for the dimmed "Closed by X · when" line (R7).
    outcome: str | None = None
    reopened: bool = False
    # Marked to move to the next revision at release (R38, R189).
    carry: bool = False
    # Its tasks, oldest first, on the single read (`GET /issues/{id}`) and a
    # command's answer; null on a list row, which carries their counts and
    # the soonest open due date, for the tile's slot and "Tasks · n" (R124).
    tasks: list[TaskProjection] | None = None
    task_counts: TaskCounts = Field(default_factory=TaskCounts)
    next_due: date | None = None
    # Canonical or explicitly sourced legacy assessment, independently of a pin.
    # pin_severity is the deprecated mirror, null when there is no pin.
    severity: PinSeverity | None
    severity_source: Literal["issue", "legacy_pin", "legacy_dfm", "unknown_legacy"]
    pin_severity: PinSeverity | None = None
    pinned_file_version_id: UUID | None = None
    # The viewer list's older-revision set (3.11b, Z1b A): the revision number whose model holds
    # the pin ("Pinned on rev N"); null elsewhere.
    pinned_on_revision: int | None = None
    # The same set on a project file (3.11d; PK3 A): the earlier version of the file holding this
    # version's Issue's pin ("Pinned on version N"); null elsewhere.
    pinned_on_version: int | None = None
    pin_draft_label: str | None = None
    # Which view the Issue's pin sits on (R325): the revision's (or a
    # draft's) 3D model or its 2D drawing; null when it has no pin.
    pin_target: Literal["model", "drawing"] | None = Field(
        default=None,
        description=(
            "Which view the Issue's one pin sits on, `model` or `drawing`; null with no pin. "
            "On a drawing the pin is the 2D `pin` annotation that carries a severity, at its "
            "`page_number`, `x_percent` and `y_percent`. An Issue raised with its own 2D "
            "annotation (`annotation_shape` pin) can hold a second `pin` row on the same "
            "drawing, with no severity: that one is the raise's mark, never the pin. Draw the "
            "pin from the row with the severity."
        ),
    )
    # For the caller (R123, R290; contract section 4.5): no read of theirs,
    # or one older than the newest of the Issue's raise and its comments by
    # anyone else.
    unread: bool = False
    # Whether the caller follows it (activity-inbox D4): its comments, closes
    # and reopens give a follower an Inbox item. Every answer sends it; it is
    # left out of `_always_sent` so the generated type keeps it optional and
    # the app's older typed fixtures still compile.
    following: bool | None = Field(
        default=None,
        description=(
            "Whether the caller follows the Issue: a follower gets an Inbox item when it is "
            "commented on, closed or reopened. False when they never followed it or unfollowed "
            "it. Changed with `PUT /issues/{issue_id}/follow`."
        ),
    )
    # The people its own text names (R122); a PATCH sends the whole list.
    mentions: list[MentionProjection] = Field(default_factory=list)
    dfm_detail: DfmDetailProjection | None = None
    messages: list[MessageProjection] = Field(default_factory=list)
    message_count: int = Field(default=0, ge=0)
    messages_truncated: bool = False
    # The people who commented, whatever `message_limit` sent (the limits
    # report ruling, so the MNT list can pass 0): the five whose last
    # comment is newest, newest first, members and guests alike, and how
    # many commented in all.
    participants: list[ParticipantProjection] = Field(default_factory=list)
    participant_count: int = Field(default=0, ge=0)
    annotations: list[AnnotationProjection] = Field(default_factory=list)
    attachments: list[AttachmentMetadata] = Field(default_factory=list)


class CollaborationProjection(CollaborationModel):
    """A list of Issues. The project list pages in the region's order (open
    Blockers first, then latest activity, newest first): `next_cursor` reads
    the next page and is null on the last (the orchestrator's wave 2 prep
    ruling). The list is live, not a snapshot: a walk may repeat or miss an
    Issue whose activity changed; the caller drops repeats by id and
    refetches on `issue.changed.v1`. A Quick Review item's list is one page,
    `next_cursor` null."""

    model_config = ConfigDict(extra="forbid", json_schema_extra=_always_sent("next_cursor", "matching_counts"))

    project_id: UUID | None
    quick_review_item_id: UUID | None = None
    thread_bucket: ThreadBucket | None = None
    thread_counts: ThreadCounts | None = None
    matching_counts: ThreadCounts | None = Field(
        default=None, description="Matching Open/Closed/Archived counts before status filtering or paging; null outside the project list.",
    )
    bucket_counts: ThreadCounts | None = Field(
        default=None,
        description=("The viewer list's tab counts (cad-lab-port-v2 3.11b; 39 X1A): every Issue of the revision (or "
                     "of the project file's version, 3.11d) per bucket, pinned or not, ignoring pin_scope, search, kind and "
                     "severity; null outside an exact viewer read (a file with pin_scope pinned, unpinned, "
                     "older_revision or on_drawing, with part and revision for a revision's file)."),
    )
    threads: list[ThreadProjection] = Field(default_factory=list)
    standalone_annotations: list[AnnotationProjection] = Field(default_factory=list)
    next_cursor: str | None = None


class ThreadMessagePage(CollaborationModel):
    thread_id: UUID
    messages: list[MessageProjection] = Field(default_factory=list)
    next_cursor: UUID | None = None


class _IssueContent(CollaborationModel):
    """What an Issue says when it is raised: its kind, title and body, a first
    comment, an annotation and the DFM detail."""

    severity: PinSeverity
    thread_type: ThreadType = "note"
    title: str = Field(min_length=1, max_length=200)
    body: str = Field(default="", max_length=20_000)
    message_body: str | None = Field(default=None, max_length=20_000)
    message_type: Literal["comment"] = "comment"
    annotation_page_number: int = Field(default=1, ge=1)
    annotation_shape: AnnotationShape | None = None
    annotation_x: float | None = Field(default=None, ge=0, le=100)
    annotation_y: float | None = Field(default=None, ge=0, le=100)
    annotation_geometry: dict[str, Any] = Field(default_factory=dict)
    priority: IssuePriority | None = None
    category: AnnotationCategory | None = None
    location_label: str | None = None
    pin_number: int | None = Field(default=None, ge=1)
    workflow_status: Literal["open"] = "open"

    @field_validator("title")
    @classmethod
    def normalize_title(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("title must not be blank")
        return normalized

    @property
    def has_annotation(self) -> bool:
        return self.annotation_shape is not None or (
            self.annotation_x is not None
            or self.annotation_y is not None
            or bool(self.annotation_geometry)
        )

    @model_validator(mode="after")
    def validate_annotation(self) -> _IssueContent:
        has_payload = (
            self.annotation_x is not None
            or self.annotation_y is not None
            or bool(self.annotation_geometry)
        )
        if self.annotation_shape is None and has_payload:
            raise ValueError("Annotation data requires an annotation shape.")
        if self.annotation_shape == "pin_3d":
            # A model pin is written only through the pin command (cad-lab-port-v2 3.11g, D7):
            # `POST /parts/{id}/revisions/{n}/pins` or `PUT /issues/{id}/pin`, whose `_pin_placement`
            # checks the record; a create route stored the geometry as sent.
            raise ValueError("Only the pin command places a model pin.")  # PK3 provisional
        if (self.annotation_x is None) != (self.annotation_y is None):
            raise ValueError("2D annotations require both x and y coordinates.")
        return self


def _mentioned(value: list[UUID]) -> list[UUID]:
    """Each person once, in the order named."""

    return list(dict.fromkeys(value))


class RaiseIssueCommand(_IssueContent):
    """Raise an Issue on one revision of a node, named by the path (R120,
    R163; contract section 4.5). `file_version_id` is a file the revision
    holds, which an annotation needs. `draft_id` is sent when a draft is
    shown: an Issue never belongs to a draft, so it is refused with
    `raise_on_revision` (R211)."""

    file_version_id: UUID | None = None
    draft_id: UUID | None = None
    # Org members named in the body: one mention row each, never the author
    # (R122).
    mentions: list[UUID] = Field(default_factory=list, max_length=50)
    # "+ Task" from the region foot: the task, born with a Finding (R124,
    # born as task); the Finding's title is sent as well, the task's own.
    task: NewTask | None = None

    _unique_mentions = field_validator("mentions")(_mentioned)

    @model_validator(mode="after")
    def annotation_needs_a_file(self) -> RaiseIssueCommand:
        if self.file_version_id is None and self.has_annotation:
            raise ValueError("An issue without a file cannot carry an annotation.")
        if self.task is not None:
            self.thread_type = "finding"
        return self


class ProjectIssueCommand(_IssueContent):
    """An Issue on a project file alone, or review feedback in a review
    session (`POST /projects/{id}/issues`): the markup tool, the GDT tool,
    DFM's composer and a review workspace's Add feedback raise here (R108,
    R170). Anything on a node's revision is raised on that revision."""

    file_version_id: UUID
    review_session_id: UUID | None = None
    mentions: list[UUID] = Field(default_factory=list, max_length=50)

    _unique_mentions = field_validator("mentions")(_mentioned)

    @model_validator(mode="before")
    @classmethod
    def not_on_a_revision(cls, value: Any) -> Any:
        if isinstance(value, dict) and any(
            value.get(key) is not None
            for key in ("part_id", "checkin_id", "release_node_id", "revision_number", "draft_id")
        ):
            raise ValueError("Raise it on the revision.")
        return value


class CreateThreadCommand(_IssueContent):
    """An Issue raised from Quick Review (`POST /quick-reviews/{item_id}/threads`,
    R170, R197): a Finding on the current revision of the node the item's
    file is assigned to. `file_version_id` is the version the page shows."""

    thread_type: Literal["finding"] = "finding"
    file_version_id: UUID


class UpdateThreadCommand(CollaborationModel):
    thread_type: ThreadType | SkipJsonSchema[None] = Field(
        default=None, json_schema_extra=lambda schema: schema.pop("default", None),
        description="Issue kind; omission preserves it. Changes require the Issue expected_version.",
    )
    # Omission leaves the assessment unchanged; an explicit null is invalid.
    severity: PinSeverity | SkipJsonSchema[None] = Field(
        default=None, json_schema_extra=lambda schema: schema.pop("default", None),
    )
    title: str | None = Field(default=None, min_length=1, max_length=200)
    body: str | None = Field(default=None, max_length=20_000)
    # Everyone the text now names, as a comment edit sends them.
    mentions: list[UUID] | None = Field(default=None, max_length=50)
    category: AnnotationCategory | None = None
    priority: IssuePriority | None = None
    annotation_x: float | None = Field(default=None, ge=0, le=100)
    annotation_y: float | None = Field(default=None, ge=0, le=100)
    annotation_geometry: dict[str, Any] | None = None
    expected_version: datetime | None = Field(default=None, validate_default=True)

    @field_validator("thread_type", mode="before")
    @classmethod
    def nonnull_kind(cls, value: Any) -> ThreadType:
        if value not in ("question", "finding", "blocker", "note"):
            raise ValueError("thread_type must be question, finding, blocker or note")
        return value

    @field_validator("expected_version")
    @classmethod
    def kind_requires_aware_version(cls, value: datetime | None, info: ValidationInfo) -> datetime | None:
        if info.data.get("thread_type") is not None and (
            value is None or value.tzinfo is None or value.utcoffset() is None
        ):
            raise PydanticCustomError("kind_expected_version", "Kind edits require a timezone-aware expected_version.")
        return value

    @field_validator("severity", mode="before")
    @classmethod
    def nonnull_severity(cls, value: Any) -> PinSeverity:
        if value not in ("crit", "maj", "min"):
            raise ValueError("severity must be crit, maj or min")
        return value

    @field_validator("expected_version", mode="before")
    @classmethod
    def severity_requires_version(cls, value: Any, info: ValidationInfo) -> Any:
        if value is None and info.data.get("severity") is not None:
            raise PydanticCustomError("severity_expected_version", "Severity edits require expected_version.")
        return value

    @field_validator("mentions")
    @classmethod
    def unique_mentions(cls, value: list[UUID] | None) -> list[UUID] | None:
        return None if value is None else _mentioned(value)

    @model_validator(mode="after")
    def validate_patch(self) -> UpdateThreadCommand:
        changed_fields = self.model_fields_set - {"expected_version"}
        if not changed_fields:
            raise ValueError("At least one thread field must be updated.")
        coordinate_fields = {"annotation_x", "annotation_y"} & self.model_fields_set
        if coordinate_fields and coordinate_fields != {"annotation_x", "annotation_y"}:
            raise ValueError("Annotation position updates require both x and y.")
        return self


class ThreadLifecycleCommand(CollaborationModel):
    """Body of the reopen, archive and restore commands."""

    expected_version: datetime | None = None


class CloseIssueCommand(CollaborationModel):
    """Close an Issue with how it ended (R121). A note closes without one
    (R175); any other kind without one is refused `outcome_required`."""

    outcome: str | None = Field(default=None, max_length=2_000)
    expected_version: datetime | None = None

    @field_validator("outcome")
    @classmethod
    def blank_is_none(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return value.strip() or None


class CarryIssueCommand(CollaborationModel):
    """Mark an open Issue on a released revision to move to the next revision
    at release, or unmark it (R38, R189)."""

    on: bool


class FollowIssueCommand(CollaborationModel):
    """Follow or unfollow an Issue (activity-inbox D4): the caller's own
    choice, which automatic following never undoes."""

    following: StrictBool


def _placed(value: dict[str, Any]) -> dict[str, Any]:
    if not value:
        raise ValueError("A placed pin requires its position.")
    return value


PIN_POSITION_DESCRIPTION = (
    "Where the pin sits, by the file's kind. On a model: the lab viewer's pin record "
    "(cad-lab-port-v2 D7), in the model's source frame (assembled world millimetres, "
    "placements baked): required position:{x,y,z} and normal:{x,y,z}; optional "
    "labelOffset:{x,y}, headOffset3d:{x,y,z}|null, cameraState:{position,target,up?,zoom?}|null, "
    "anchor:{v:1, frame:'source-mm', target, snap, partId, componentId, occurrenceLabel, entity|null, "
    "topology, generation, toleranceMm, cap?}|null, savedCut:object|null, drawings:object|null "
    "(at most 65536 bytes serialised), calloutId:string (a uuid in its canonical form: the GD&T "
    "callout the Issue was raised from; batch-1 R6 13A). No other key. Inside anchor, savedCut and "
    "drawings only the shape is checked; the viewer owns their content. Whether the callout still "
    "exists is not checked. On a drawing: `{page, x_percent, y_percent}`, the page an integer from 1 "
    "to 10000 and each percent from 0 to 100, plus an optional labelOffset. A model's placement on a "
    "drawing, or a drawing's on a model, is 422. On an existing model pin, PUT with only labelOffset, "
    "headOffset3d, drawings or calloutId keeps everything else; PUT with a new position keeps those "
    "four when absent and replaces anchor, savedCut and cameraState with what is sent (absent means "
    "cleared). The link to a callout ends only with the pin's removal."
)


class PutThreadPinCommand(CollaborationModel):
    """Place an Issue's one pin, or move it (R169): the file it sits on, the
    viewer's position and a severity (R168). The file is the model or the
    drawing of the Issue's revision, or of a live draft from that revision,
    which the body then names (R212, R325)."""

    file_version_id: UUID
    position: dict[str, Any] = Field(description=PIN_POSITION_DESCRIPTION)
    severity: PinSeverity
    draft_id: UUID | None = None
    expected_version: datetime | None = None

    _placed = field_validator("position")(_placed)


class PlacePinCommand(CollaborationModel):
    """Publish a complete Issue and its one exact-file pin atomically."""

    file_version_id: UUID
    position: dict[str, Any] = Field(description=PIN_POSITION_DESCRIPTION)
    severity: PinSeverity
    title: str = Field(min_length=1, max_length=200)
    body: str = Field(min_length=1, max_length=20_000)
    thread_type: ThreadType = "finding"
    mentions: list[UUID] = Field(default_factory=list, max_length=50)
    draft_id: UUID | None = None
    upload_stage_id: UUID | None = None
    staged_attachment_ids: list[UUID] = Field(default_factory=list, max_length=10)

    _placed = field_validator("position")(_placed)
    _unique_mentions = field_validator("mentions")(_mentioned)

    @field_validator("title", "body")
    @classmethod
    def nonblank(cls, value: str, info) -> str:
        if not value.strip():
            raise ValueError(f"{info.field_name} must not be blank")
        return value.strip() if info.field_name == "title" else value

    @field_validator("staged_attachment_ids")
    @classmethod
    def canonical_files(cls, value: list[UUID]) -> list[UUID]:
        if len(set(value)) != len(value):
            raise ValueError("Each staged attachment must be selected once.")
        return sorted(value)

    @model_validator(mode="after")
    def selected_files_need_stage(self) -> PlacePinCommand:
        if self.staged_attachment_ids and self.upload_stage_id is None:
            raise ValueError("Selected attachments require an upload stage.")
        return self


class DeleteThreadPinCommand(CollaborationModel):
    expected_version: datetime | None = None


class CreateMessageCommand(CollaborationModel):
    """A comment, and the org members it names (R122, R174)."""

    body: str = Field(min_length=1, max_length=20_000)
    mentions: list[UUID] = Field(default_factory=list, max_length=50)

    _unique_mentions = field_validator("mentions")(_mentioned)


class EditCommentCommand(CollaborationModel):
    """Its author's new text and the whole list of people it now names: a
    newly named person gets a mention row, a removed name's unopened row goes
    (R174, R248)."""

    expected_version: AwareDatetime = Field(
        description="The edited message's updated_at from the original read, not the Issue version."
    )
    body: str = Field(min_length=1, max_length=20_000)
    mentions: list[UUID] = Field(default_factory=list, max_length=50)

    _unique_mentions = field_validator("mentions")(_mentioned)


class MarkupCommand(CollaborationModel):
    mode: Literal["append", "replace"]
    strokes: list[Any] | None = Field(default=None, min_length=1, max_length=100)
    batch_id: UUID | None = None
    expected_geometry: dict[str, Any] | None = None
    geometry: dict[str, Any] | None = None

    @model_validator(mode="after")
    def validate_mode_payload(self) -> MarkupCommand:
        if self.mode == "append":
            if self.strokes is None:
                raise ValueError("Append markup requires strokes.")
            if self.expected_geometry is not None or self.geometry is not None:
                raise ValueError("Append markup cannot include replacement geometry.")
        else:
            if self.expected_geometry is None or self.geometry is None:
                raise ValueError(
                    "Replace markup requires expected and replacement geometry."
                )
            if self.strokes is not None or self.batch_id is not None:
                raise ValueError("Replace markup cannot include an append batch.")
        return self


class DeleteMarkupCommand(CollaborationModel):
    expected_geometry: dict[str, Any]


class AttachmentDeletion(CollaborationModel):
    deletion_id: UUID
    storage_path: str


class OperationReceipt(CollaborationModel):
    operation_id: UUID
    thread_id: UUID
    deletion_items: list[AttachmentDeletion] = Field(default_factory=list)


class RevisionSummaryTarget(CollaborationModel):
    """One exact saved-revision target: the displayed release node of a Part."""

    part_id: UUID
    release_node_id: UUID


class RevisionSummariesRequest(CollaborationModel):
    # The raw bound applies before deduplication: more than 100 submitted
    # rows is a validation error even when the distinct set would fit.
    # Duplicates within the bound collapse server-side.
    targets: list[RevisionSummaryTarget] = Field(max_length=100)


class RevisionSummaryPriorityCounts(CollaborationModel):
    """Assessed open Issues counted once, pinned or unpinned. Canonical severity
    wins over known legacy pin/DFM values; unknown legacy is in no bucket."""

    critical: int
    major: int
    minor: int


class RevisionSummaryEditor(CollaborationModel):
    # Nullable but never optional: the key is always present in the payload.
    user_id: UUID | None
    display_name: str = Field(min_length=1)


class RevisionSummaryLastEdit(CollaborationModel):
    at: datetime
    by: RevisionSummaryEditor | None


class RevisionSummaryProjection(CollaborationModel):
    part_id: UUID
    release_node_id: UUID
    checkin_id: UUID | None
    open_issue_count: int = Field(
        ge=0,
        description=(
            "All open or in-progress, unarchived Issues on this exact release, "
            "excluding review-session feedback, as on the structure read. "
            "Includes unpinned and fileless Issues; independent of severity "
            "and promoted check-in. Always present, zero when none."
        ),
    )
    priority_counts: RevisionSummaryPriorityCounts = Field(
        description=(
            "Open or in-progress, unarchived Issues by effective severity, once per Issue "
            "whether pinned or unpinned. Canonical severity precedes known legacy pin/DFM "
            "values; unknown legacy is excluded from these three buckets."
        )
    )
    last_edit: RevisionSummaryLastEdit | None


class RevisionSummariesResponse(CollaborationModel):
    summaries: list[RevisionSummaryProjection]
