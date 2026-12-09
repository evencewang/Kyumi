from __future__ import annotations

from typing import Literal, TypeAlias


RevisionTag: TypeAlias = Literal[
    "design_change",
    "fix",
    "investigation",
    "cost",
    "manufacturability",
    "supplier_request",
    "okt",
    "nokt",
]


def validate_revision_tags(tags: list[RevisionTag]) -> list[RevisionTag]:
    if len(tags) != len(set(tags)):
        raise ValueError("Each revision tag may appear only once.")
    if "okt" in tags and "nokt" in tags:
        raise ValueError("OKT and NOKT cannot both describe one check-in.")
    return tags
