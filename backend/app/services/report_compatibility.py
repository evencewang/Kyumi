from __future__ import annotations

from typing import Any


def canonical_report_payload(payload: dict[str, Any]) -> dict[str, Any]:
    """Expose immutable pre-rename report snapshots through canonical keys."""
    if isinstance(payload.get("milestone_plan"), dict):
        return payload

    legacy_plan = payload.get("phase_gate")
    if not isinstance(legacy_plan, dict):
        return payload

    milestone_plan = dict(legacy_plan)
    if "milestones" not in milestone_plan and isinstance(
        milestone_plan.get("phases"), list
    ):
        milestone_plan["milestones"] = milestone_plan["phases"]
    return {**payload, "milestone_plan": milestone_plan}


def canonical_ai_result(result: dict[str, Any]) -> dict[str, Any]:
    """Alias legacy decision fields without mutating persisted AI output."""
    decision_log = result.get("decision_log")
    if not isinstance(decision_log, list):
        return result

    changed = False
    normalized: list[Any] = []
    for decision in decision_log:
        if (
            isinstance(decision, dict)
            and "milestone_code" not in decision
            and "phase_code" in decision
        ):
            decision = {**decision, "milestone_code": decision["phase_code"]}
            changed = True
        normalized.append(decision)
    return {**result, "decision_log": normalized} if changed else result
