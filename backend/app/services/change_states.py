"""The Change lifecycle vocabulary, in one place.

A Change is *in flight* until it reaches a state it can never leave. That is
why every reader spells the question `change_state.not_in(TERMINAL_CHANGE_STATES)`
rather than listing the open states: a state nobody has classified yet is open,
and open is the safe default — an unknown state read as terminal would show a
Part somebody is mid-edit on as settled.

This lives in one module because several readers ask it and they must agree:

- `versions.project_tree_projection` — the containment tree's `has_open_change`
  badge;
- `product_structure_kernel.load_structure_state` — a definition's in-flight
  state.

`archived_state_for` is the mapping the rebuild's cutover archive step uses.
Private copies of this list, named for opposite things, once let readers
disagree about the same Part; `tests/test_change_states_contract.py` fails if a
second copy appears.
"""

from __future__ import annotations

TERMINAL_CHANGE_STATES: tuple[str, ...] = (
    "request_rejected",
    "withdrawn",
    "abandoned",
    "released",
    "superseded",
)


def archived_state_for(change_state: str | None) -> str | None:
    """Which terminal state archiving *this* Change lands in, or None if it cannot.

    The invariant: `withdrawn` means nothing was ever built, `abandoned` means
    work exists and is being thrown away. Which applies is decided by how far
    the Change got, never by the caller — a hard-coded `withdrawn` on a Change
    that has check-ins would claim a clean cancellation over real CAD work, and
    the shipped state guards refuse it outright.

    It lives here rather than inside the one command that first needed it
    because change 06 asks the same question again: the paired Change on the
    other side of a rejected move. Two callers, one answer.

    Not three — the supersede cascade is deliberately not one of them. Design 8
    reverses the leaf-level rule there: a losing request's baseline is gone, so
    every leaf Change it authorized is abandoned *whatever state it reached*,
    including states this function maps to `withdrawn`. That is a different
    question with a different answer, and routing it through here would quietly
    make it agree with a rule it is meant to contradict.
    """
    if change_state in {"draft", "request_submitted", "request_approved", "checked_out"}:
        return "withdrawn"
    if change_state in {"checked_in", "in_review", "approved", "rejected"}:
        return "abandoned"
    return None
