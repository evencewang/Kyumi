"""Order a flat Part list into a depth-first tree."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any
from uuid import UUID


def _identity(value: Any) -> UUID | None:
    return None if value is None else UUID(str(value))


def _sibling_order(row: Mapping[str, Any]) -> tuple[str, str]:
    # Case-insensitive by name, then by id so equal names still have one answer
    # rather than whatever order the rows arrived in.
    return (str(row.get("name") or "").lower(), str(row["id"]))


def build_tree(
    rows: Sequence[Mapping[str, Any]],
    *,
    root_part_id: UUID | None = None,
) -> list[dict[str, Any]]:
    """Return `rows` depth-first from the root, each stamped with its `depth`.

    Siblings are ordered by name, case-insensitively, and ties broken by id. The
    client indents by `depth` and renders in the order given, so this ordering
    is the rendered tree.

    `root_part_id` anchors the walk at one Part, and that Part comes back at
    depth 0. Naming a Part that is not in `rows` returns nothing rather than
    raising: it is simply not in this project, which is what the caller's org
    and project filters already decided.

    Rows whose parent is missing are left out. Cycles terminate. Neither is
    reachable through the product — the parent foreign key and the acyclic
    trigger see to that — but a walk that hangs or silently promotes an orphan
    to the top of someone's tree is a bad way to find out otherwise.
    """
    children: dict[UUID | None, list[Mapping[str, Any]]] = {}
    by_id: dict[UUID, Mapping[str, Any]] = {}
    for row in rows:
        identity = _identity(row["id"])
        if identity is None:
            continue
        by_id[identity] = row
        children.setdefault(_identity(row.get("parent_part_id")), []).append(row)
    for bucket in children.values():
        bucket.sort(key=_sibling_order)

    if root_part_id is None:
        roots = children.get(None, [])
    else:
        anchor = by_id.get(root_part_id)
        roots = [anchor] if anchor is not None else []

    ordered: list[dict[str, Any]] = []
    visited: set[UUID] = set()
    stack: list[tuple[Mapping[str, Any], int]] = [
        (row, 0) for row in reversed(roots)
    ]
    while stack:
        row, depth = stack.pop()
        identity = _identity(row["id"])
        if identity is None or identity in visited:
            continue
        visited.add(identity)
        ordered.append({**row, "depth": depth})
        for child in reversed(children.get(identity, [])):
            stack.append((child, depth + 1))
    return ordered
