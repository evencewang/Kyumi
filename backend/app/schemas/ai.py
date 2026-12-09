from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field


class AiKeyEvent(BaseModel):
    event_ids: list[str] = Field(min_length=1)
    summary: str = Field(min_length=1)
    significance: str = Field(min_length=1)


class AiOpenRisk(BaseModel):
    event_ids: list[str] = Field(min_length=1)
    description: str = Field(min_length=1)
    severity: Literal["low", "medium", "high"]


class AiFollowUpAction(BaseModel):
    event_ids: list[str] = Field(min_length=1)
    action: str = Field(min_length=1)
    owner_hint: str | None = None


class AiDecisionChange(BaseModel):
    from_value: str = Field(min_length=1)
    to_value: str = Field(min_length=1)


class AiDecision(BaseModel):
    event_ids: list[str] = Field(min_length=1)
    title: str = Field(min_length=1)
    change: AiDecisionChange | None = None
    outcome: Literal["approved", "rejected", "deferred", "changed"]
    decided_at: str | None = None
    decider_hint: str | None = None
    milestone_code: str | None = None
    rationale: str = Field(min_length=1)
    impact: str = Field(min_length=1)
    key_takeaways: list[str] = Field(default_factory=list)


class AiSynthesisResult(BaseModel):
    executive_summary: str = Field(min_length=1)
    key_events: list[AiKeyEvent] = Field(default_factory=list)
    open_risks: list[AiOpenRisk] = Field(default_factory=list)
    decision_summary: str = Field(min_length=1)
    follow_up_actions: list[AiFollowUpAction] = Field(default_factory=list)
    # Named decision_log (not "decisions") so the AI output can never share a
    # key with the deterministic payload's review-decision rows — the
    # DETERMINISTIC_FIELD_NAMES guard below depends on that separation.
    decision_log: list[AiDecision] = Field(default_factory=list)


DETERMINISTIC_FIELD_NAMES = frozenset({
    "payload_version",
    "report_type",
    "project_id",
    "file_id",
    "file_version_id",
    "checkin_id",
    "revision_set_id",
    "review_session_id",
    "scope",
    "project",
    "review_session",
    "checkin",
    "checkins",
    "submission",
    "submissions",
    "reviews",
    "decisions",
    "decision",
    "package_files",
    "participants",
    "events",
    "counts",
    "milestone_plan",
    "snapshot_at",
    "payload_hash",
    "payload_hash_algorithm",
    "payload_hash_scope",
})


# Open risks are surfaced highest-priority first. Severity is validated as a
# Literal below, so every value is guaranteed to be a key here.
# Mirrored on the frontend by AI_RISK_SEVERITY_ORDER in kyumi-app
# (src/lib/report-api.ts) — keep both in sync if severities ever change.
_SEVERITY_ORDER: dict[str, int] = {"high": 0, "medium": 1, "low": 2}


class AiValidationError(Exception):
    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


def validate_ai_result(
    raw: dict[str, Any],
    valid_event_ids: set[str],
) -> AiSynthesisResult:
    for field_name in DETERMINISTIC_FIELD_NAMES:
        if field_name in raw:
            raise AiValidationError(
                f"AI output must not contain deterministic field '{field_name}'.",
            )

    result = AiSynthesisResult.model_validate(raw)

    all_cited = set[str]()
    for event in result.key_events:
        all_cited.update(event.event_ids)
    for risk in result.open_risks:
        all_cited.update(risk.event_ids)
    for action in result.follow_up_actions:
        all_cited.update(action.event_ids)
    for decision in result.decision_log:
        all_cited.update(decision.event_ids)

    invalid_ids = all_cited - valid_event_ids
    if invalid_ids:
        raise AiValidationError(
            f"AI cited {len(invalid_ids)} event_id(s) not in the deterministic payload: "
            f"{', '.join(sorted(invalid_ids)[:5])}.",
        )

    # Canonically order open risks highest-priority first so every consumer
    # (persisted result_json, rendered markdown, PDF) reflects the same order.
    # list.sort is stable, so the model's relative order is kept within a severity.
    result.open_risks.sort(key=lambda risk: _SEVERITY_ORDER[risk.severity])

    return result
