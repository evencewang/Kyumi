from __future__ import annotations

import json
import math
from datetime import datetime
from typing import Any
from uuid import UUID


_MAX_METADATA_BYTES = 16 * 1024
_MAX_LABEL_LENGTH = 160

_EVENT_FIELDS: dict[tuple[str, str | None], dict[str, str]] = {
    ("dfm_pin_thread_created", "dfm_thread_details"): {
        "thread_id": "uuid", "review_session_id": "uuid_or_null",
        "file_version_id": "uuid_or_null", "annotation_id": "uuid_or_null",
        "thread_type": "string", "summary": "string", "priority": "string",
        "category": "string_or_null", "location_label": "string_or_null",
        "pin_number": "integer_or_null", "workflow_status": "string",
    },
    ("fai_report_created", "fai_reports"): {
        "report_number": "integer", "tool_version": "string",
        "milestone_id": "uuid", "file_version_id": "uuid",
    },
    ("fai_report_submitted", "fai_reports"): {"report_number": "integer"},
    ("fai_report_approved", "fai_reports"): {
        "report_number": "integer", "decision": "string_or_null", "milestone_id": "uuid",
    },
    ("fai_report_rejected", "fai_reports"): {
        "report_number": "integer", "decision": "string_or_null", "milestone_id": "uuid",
    },
    ("file_initial_version_uploaded", "file_versions"): {
        "file_id": "uuid", "file_name": "string", "file_type": "string",
        "file_version_id": "uuid", "version_number": "integer",
        "file_size_bytes": "integer", "mime_type": "string",
        "change_summary": "string_or_null",
    },
    ("file_revision_uploaded", "file_versions"): {
        "file_id": "uuid", "file_name": "string", "file_type": "string",
        "file_version_id": "uuid", "version_number": "integer",
        "file_size_bytes": "integer", "mime_type": "string",
        "change_summary": "string_or_null",
    },
    ("milestone_advanced", "milestones"): {
        "code": "string", "old_status": "string", "new_status": "string",
    },
    # Append-only history keeps the pre-rename event/table pair. New writes use
    # the canonical entry above; this alias only preserves historical metadata.
    ("phase_advanced", "phases"): {
        "code": "string", "old_status": "string", "new_status": "string",
    },
    ("project_created", "projects"): {"name": "string"},
    ("part_lock_force_released", "parts"): {
        "part_id": "uuid", "change_id": "uuid", "actor_user_id": "uuid",
        "released_holder_id": "uuid", "released_holder_name": "string",
    },
    ("part_member_added", "part_members"): {
        "part_id": "uuid", "file_id": "uuid", "role": "string",
        "replaced_file_id": "uuid_or_null",
    },
    ("part_member_replaced", "part_members"): {
        "part_id": "uuid", "file_id": "uuid", "role": "string",
        "replaced_file_id": "uuid_or_null",
    },
    ("part_member_removed", "part_members"): {
        "part_id": "uuid", "file_id": "uuid", "role": "string",
        "replaced_file_id": "uuid_or_null",
    },
    ("review_participant_assigned", "review_session_assignees"): {
        "review_session_id": "uuid", "participant_user_id": "uuid",
        "review_participant_role": "string", "assigned_at": "rfc3339_or_null",
    },
    ("review_participant_completed", "review_session_assignees"): {
        "review_session_id": "uuid", "participant_user_id": "uuid",
        "review_participant_role": "string", "completed_at": "rfc3339_or_null",
    },
    ("review_finalized", "review_decisions"): {
        "review_session_id": "uuid", "checkin_id": "uuid_or_null",
        "file_version_id": "uuid_or_null",
        "revision_set_id": "uuid_or_null", "outcome": "string",
        "closed_at": "rfc3339_or_null",
    },
    ("review_decision_recorded", "review_decisions"): {
        "review_session_id": "uuid", "checkin_id": "uuid_or_null",
        "file_version_id": "uuid_or_null",
        "revision_set_id": "uuid_or_null", "outcome": "string",
        "unresolved_issue_snapshot": "unresolved_issue_snapshot",
        "unresolved_issue_acknowledged": "boolean",
    },
    ("review_launched", "review_sessions"): {
        "review_session_id": "uuid", "review_title": "string",
        "session_type": "string", "status": "string",
        "checkin_id": "uuid_or_null",
        "file_version_id": "uuid_or_null", "revision_set_id": "uuid_or_null",
        "due_at": "rfc3339_or_null",
    },
    ("submission_file_version_added", "revision_set_files"): {
        "revision_set_id": "uuid", "revision_set_file_id": "uuid",
        "file_id": "uuid_or_null", "file_name": "string_or_null",
        "file_version_id": "uuid", "version_number": "integer_or_null", "role": "string",
    },
    ("submission_created", "revision_sets"): {
        "revision_set_id": "uuid", "label": "string",
        "status": "string",
    },
    ("thread_message_created", "thread_messages"): {
        "thread_id": "uuid", "message_id": "uuid",
        "review_session_id": "uuid_or_null", "file_version_id": "uuid_or_null",
        "summary": "string", "message_type": "string",
        # From the 21-issues-tasks G3 fix migration on: the Issue's node and
        # revision when the comment was posted.
        "part_id": "uuid_or_null", "release_node_id": "uuid_or_null",
    },
    # Written before the rebuild dropped the source tables: old rows keep
    # their metadata whatever table they name.
    ("review_participant_project_access_granted", None): {
        "review_session_id": "uuid", "participant_user_id": "uuid",
        "review_participant_role": "string", "granted_project_role_key": "string",
        "grant_reason": "string",
    },
    # A rename's source was its ledger row and is now its command receipt.
    ("thread_title_renamed", None): {
        "thread_id": "uuid", "title": "string", "old_title": "string",
        "new_title": "string", "file_version_id": "uuid_or_null",
    },
    ("file_deleted", "files"): {
        "file_id": "uuid", "file_name": "string", "file_type": "string",
        "version_count": "integer", "latest_version_number": "integer_or_null",
    },
    ("review_decision_finalized", None): {
        "review_title": "string", "outcome": "string",
        "submission_package_label": "string_or_null", "submission_label": "string_or_null",
        "package_label": "string_or_null", "file_name": "string_or_null",
        "unresolved_issue_snapshot": "unresolved_issue_snapshot",
        "decision_note": "string_or_null",
    },
    ("review_input_completed", None): {"review_title": "string"},
    # --- Exact Part/Check-in side-card activity (complete-mnt-side-card-data).
    # Every canonical check-in-scoped action carries the exact Part and
    # Check-in it belongs to so the filtered read can scope without synthesis.
    # Subject names never ride in metadata: a label is projected only after
    # the read confirms the subject row is visible (see activity_catalog).
    ("checkin_created", "checkins"): {
        "part_id": "uuid", "checkin_id": "uuid", "node_id": "uuid_or_null",
        "seq": "integer",
    },
    ("checkin_file_recorded", "checkin_files"): {
        "part_id": "uuid", "checkin_id": "uuid", "file_id": "uuid",
        "file_version_id": "uuid", "role": "string",
    },
    # A Revision 1 write records only what changed (10-drafts B6, wave 1 close).
    ("checkin_file_replaced", "checkin_files"): {
        "part_id": "uuid", "checkin_id": "uuid", "file_id": "uuid",
        "file_version_id": "uuid", "role": "string",
        "replaced_file_id": "uuid", "replaced_file_version_id": "uuid",
    },
    ("checkin_file_removed", "checkin_files"): {
        "part_id": "uuid", "checkin_id": "uuid", "file_id": "uuid",
        "file_version_id": "uuid", "role": "string",
    },
    ("thread_status_changed", "threads"): {
        "part_id": "uuid_or_null", "checkin_id": "uuid_or_null",
        "release_node_id": "uuid_or_null",
        "thread_id": "uuid", "old_status": "string_or_null",
        "new_status": "string", "file_version_id": "uuid_or_null",
        "status_message": "string_or_null",
    },
    # A revision released, one with no files too (21-issues-tasks G3 fix).
    ("revision_released", "nodes"): {
        "part_id": "uuid", "release_node_id": "uuid", "revision_number": "integer",
    },
    # An up-rev withdrawn (20-uprev), on its draft's from-revision (B12).
    ("uprev_withdrawn", "uprev_requests"): {
        "part_id": "uuid", "draft_id": "uuid", "request_id": "uuid", "reason": "string",
    },
    # An Issue archived or restored (21-issues-tasks G1 fix), on the
    # per-revision read.
    ("thread_archived", "threads"): {
        "part_id": "uuid", "checkin_id": "uuid_or_null", "release_node_id": "uuid_or_null",
        "thread_id": "uuid", "file_version_id": "uuid_or_null",
    },
    ("thread_restored", "threads"): {
        "part_id": "uuid", "checkin_id": "uuid_or_null", "release_node_id": "uuid_or_null",
        "thread_id": "uuid", "file_version_id": "uuid_or_null",
    },
    # Related supplemental associations are written by the Related lane; the
    # table it owns is not pinned here so the canonical action projects the
    # same way whichever source table carries it.
    ("related_file_associated", None): {
        "part_id": "uuid", "checkin_id": "uuid", "association_id": "uuid",
        "file_id": "uuid", "file_version_id": "uuid", "classification": "string",
    },
    ("related_file_removed", None): {
        "part_id": "uuid", "checkin_id": "uuid", "association_id": "uuid",
        "file_id": "uuid", "file_version_id": "uuid", "classification": "string",
    },
}


# Canonical actions the exact Part/Check-in activity read derives from. The
# existing `file_deleted` project audit rows join the file filter through the
# check-in's persisted fileset — no new event is minted for a deletion.
CHECKIN_CREATED = "checkin_created"
CHECKIN_FILE_RECORDED = "checkin_file_recorded"
CHECKIN_FILE_REPLACED = "checkin_file_replaced"
CHECKIN_FILE_REMOVED = "checkin_file_removed"
THREAD_STATUS_CHANGED = "thread_status_changed"
THREAD_MESSAGE_CREATED = "thread_message_created"
REVISION_RELEASED = "revision_released"
THREAD_ARCHIVED = "thread_archived"
THREAD_RESTORED = "thread_restored"
UPREV_WITHDRAWN = "uprev_withdrawn"
RELATED_FILE_ASSOCIATED = "related_file_associated"
RELATED_FILE_REMOVED = "related_file_removed"
FILE_DELETED = "file_deleted"

# `checkin_created` is All-only: the approved frames keep the revision-created
# entry out of the Files and Threads filters ("kind, never liveness" cuts the
# other way for the revision row itself).
# The actions each Activity filter of a revision may select (21-issues-tasks
# B12). The up-rev line is All-only, like the revision-created one.
REVISION_ACTIVITY_FILTER_ACTIONS: dict[str, frozenset[str]] = {
    "all": frozenset(
        {
            CHECKIN_CREATED,
            REVISION_RELEASED,
            CHECKIN_FILE_RECORDED,
            CHECKIN_FILE_REPLACED,
            CHECKIN_FILE_REMOVED,
            THREAD_STATUS_CHANGED,
            THREAD_MESSAGE_CREATED,
            THREAD_ARCHIVED,
            THREAD_RESTORED,
            RELATED_FILE_ASSOCIATED,
            RELATED_FILE_REMOVED,
            FILE_DELETED,
            UPREV_WITHDRAWN,
        }
    ),
    "threads": frozenset(
        {THREAD_STATUS_CHANGED, THREAD_MESSAGE_CREATED, THREAD_ARCHIVED, THREAD_RESTORED}
    ),
    "files": frozenset(
        {
            CHECKIN_FILE_RECORDED,
            CHECKIN_FILE_REPLACED,
            CHECKIN_FILE_REMOVED,
            RELATED_FILE_ASSOCIATED,
            RELATED_FILE_REMOVED,
            FILE_DELETED,
        }
    ),
}


def revision_activity_actions(activity_filter: str) -> frozenset[str]:
    """The persisted actions one Activity filter may select."""
    actions = REVISION_ACTIVITY_FILTER_ACTIONS.get(activity_filter)
    if actions is None:
        raise ValueError(f"unknown activity filter: {activity_filter}")
    return actions


def revision_activity_kind(event_type: str) -> str:
    """The All/Threads/Files entry classification for one persisted action."""
    if event_type in {CHECKIN_CREATED, REVISION_RELEASED}:
        return "revision"
    if event_type in {
        THREAD_STATUS_CHANGED,
        THREAD_MESSAGE_CREATED,
        THREAD_ARCHIVED,
        THREAD_RESTORED,
    }:
        return "thread"
    if event_type == UPREV_WITHDRAWN:
        return "uprev"
    if event_type in {
        CHECKIN_FILE_RECORDED,
        CHECKIN_FILE_REPLACED,
        CHECKIN_FILE_REMOVED,
        RELATED_FILE_ASSOCIATED,
        RELATED_FILE_REMOVED,
        FILE_DELETED,
    }:
        return "file"
    raise ValueError(f"unknown check-in activity action: {event_type}")


def safe_activity_label(value: Any) -> str | None:
    if not isinstance(value, str) or not value or len(value) > _MAX_LABEL_LENGTH:
        return None
    if any(ord(character) < 32 or ord(character) == 127 for character in value):
        return None
    return value


def project_activity_metadata(
    event_type: str,
    source_table: str,
    metadata: Any,
) -> dict[str, Any]:
    allowed = _EVENT_FIELDS.get((event_type, source_table))
    if allowed is None:
        allowed = _EVENT_FIELDS.get((event_type, None))
    if allowed is None or not isinstance(metadata, dict):
        return {}

    projected = {
        key: value
        for key, expected_type in allowed.items()
        if key in metadata and _matches_type(metadata[key], expected_type)
        for value in [metadata[key]]
    }
    encoded = json.dumps(projected, separators=(",", ":"), ensure_ascii=False)
    return projected if len(encoded.encode("utf-8")) <= _MAX_METADATA_BYTES else {}


def _matches_type(value: Any, expected_type: str) -> bool:
    if expected_type.endswith("_or_null") and value is None:
        return True
    base_type = expected_type.removesuffix("_or_null")
    if base_type == "string":
        return isinstance(value, str)
    if base_type == "integer":
        return isinstance(value, int) and not isinstance(value, bool)
    if base_type == "boolean":
        return isinstance(value, bool)
    if base_type == "uuid":
        return _is_uuid(value)
    if base_type == "rfc3339":
        return _is_rfc3339(value)
    if base_type == "unresolved_issue_snapshot":
        return _is_unresolved_issue_snapshot(value)
    return False


def _is_uuid(value: Any) -> bool:
    if not isinstance(value, str):
        return False
    try:
        return str(UUID(value)) == value.lower()
    except ValueError:
        return False


def _is_rfc3339(value: Any) -> bool:
    if not isinstance(value, str):
        return False
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return False
    return parsed.tzinfo is not None


def _is_unresolved_issue_snapshot(value: Any) -> bool:
    if not isinstance(value, dict) or not _integer(value.get("total")):
        return False
    for field in ("by_status", "by_priority"):
        mapping = value.get(field)
        if not isinstance(mapping, dict) or not all(
            isinstance(key, str) and _integer(count) for key, count in mapping.items()
        ):
            return False
    rows = value.get("by_status_priority")
    return isinstance(rows, list) and all(
        isinstance(row, dict)
        and isinstance(row.get("workflow_status"), str)
        and isinstance(row.get("priority"), str)
        and _integer(row.get("count"))
        for row in rows
    )


def _integer(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and math.isfinite(value)
