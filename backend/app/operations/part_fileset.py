from __future__ import annotations

from collections.abc import Iterable
from typing import Any, Literal, TypeAlias


PartFileRole: TypeAlias = Literal["model", "drawing"]


def part_file_role(file_type: str) -> PartFileRole:
    """Map the canonical persisted file type to its Part presentation role.

    A node's own record is a model and a drawing; `other` is neither, and is
    kept as a related file alone (R336), so it has no role here.
    """

    role = part_file_role_or_none(file_type)
    if role is None:
        raise ValueError(f"Unsupported Part file type: {file_type}")
    return role


def part_file_role_or_none(file_type: str) -> PartFileRole | None:
    """The role, or None for a type no slot takes (`other`, R336)."""

    if file_type == "cad":
        return "model"
    if file_type in {"pdf", "image"}:
        return "drawing"
    return None


def part_file_order_key(file: dict[str, Any]) -> tuple[int, str, str]:
    """Stable model-first ordering for generic peer-fileset presentation."""

    role = str(file.get("role") or "")
    if not role:
        try:
            role = part_file_role(str(file.get("file_type") or ""))
        except ValueError:
            role = ""
    role_rank = {"model": 0, "drawing": 1}.get(role, 2)
    name = str(file.get("file_name") or "").casefold()
    identity = str(file.get("file_id") or file.get("file_version_id") or "")
    return role_rank, name, identity


def order_part_files(files: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    return sorted(files, key=part_file_order_key)
