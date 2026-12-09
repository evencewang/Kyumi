"""GD&T frames, datums, texts, surface finishes and welds on one file version (cad-lab-port-v2
card 7.3; design D8, 28.3A, 29.3A, R3-10A, PK6 A).

`GET /v1/files/{fv}/cad-annotations` lists the file version's items for anyone who may read the
file; `PUT /v1/files/{fv}/cad-annotations/{id}` saves one item (create or replace; the lab's
`annotations.save(item, expectedVersion?)`) and `DELETE` removes it (`remove(id, expectedVersion)`),
both for anyone who may write the file. The record is the lab's own normalised item
(`annotation-model.js`: `type`, `anchor`, `position`, `normal`, `boxOffset3d`, `leader`, `standard`,
the type's content, `raisedBy`, `createdAt`, `updatedAt`, `semantic` null); the API checks the
shape the database keys on (the type, the anchor's part and entity, the standard, the size) and
the lab owns the content (R4-1A). Each item carries a `version` the server changes on every save;
a save or a removal that names `expectedVersion` is refused (409) when another person saved since,
which is how ⌘Z drops a stale step (39 M5A); a save without it is the last save and wins (R3-10A).
Field names are camelCase on purpose: the lab's wire contract.
"""
from __future__ import annotations

from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator
from pydantic_core import PydanticCustomError

KINDS = ("gdt", "datum", "text", "finish", "weld")  # the lab's ANNOTATION_TYPES
STANDARDS = ("asme", "iso")  # the lab's STANDARDS
ENTITY_KINDS = ("face", "edge", "vertex")
MAX_RECORD_BYTES = 32 * 1024
Kind = Literal["gdt", "datum", "text", "finish", "weld"]


class AnnotationAddedBy(BaseModel):
    model_config = ConfigDict(extra="forbid")

    userId: UUID | None = None
    name: str | None = None


class CadAnnotationView(BaseModel):
    """One item as the viewer keeps it, plus the server's `id`, `version` and `addedBy` (D2's
    `AnnotationView`)."""

    model_config = ConfigDict(extra="forbid")

    id: UUID
    fileVersionId: UUID
    version: UUID
    kind: Kind
    record: dict[str, Any]
    addedBy: AnnotationAddedBy
    createdAt: datetime
    updatedAt: datetime


class CadAnnotationsV1(BaseModel):
    model_config = ConfigDict(extra="forbid")

    fileVersionId: UUID
    items: list[CadAnnotationView] = Field(default_factory=list)


class CadAnnotationSave(BaseModel):
    """The lab's item to save under the path's id, with the version the caller last read (an undo
    step names it; an ordinary save may leave it out and wins)."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    record: dict[str, Any] = Field(description="The lab's normalised annotation record (annotation-model.js).")
    expectedVersion: UUID | None = Field(default=None, description="The item's version the caller last read; a mismatch is 409.")

    @model_validator(mode="after")
    def _shape(self) -> "CadAnnotationSave":
        import json

        record = self.record
        kind = record.get("type")
        if kind not in KINDS:
            raise PydanticCustomError("annotation_type", "The annotation type is not one the viewer keeps.")
        anchor = record.get("anchor")
        if not isinstance(anchor, dict) or not isinstance(anchor.get("partId"), str) or not anchor["partId"]:
            raise PydanticCustomError("annotation_anchor", "The annotation anchor must name its part.")
        topology = anchor.get("topology")
        if topology is not None and not isinstance(topology, str):
            raise PydanticCustomError("annotation_anchor", "The anchor's topology digest must be a string or null.")
        entity = anchor.get("entity")
        if entity is not None and not (isinstance(entity, dict) and entity.get("kind") in ENTITY_KINDS
                                       and isinstance(entity.get("index"), int) and not isinstance(entity.get("index"), bool)
                                       and entity["index"] >= 0):
            raise PydanticCustomError("annotation_anchor", "The anchor's entity must be a face, edge or vertex index, or null.")
        if record.get("standard", "asme") not in STANDARDS:
            raise PydanticCustomError("annotation_standard", "The annotation standard must be asme or iso.")
        if record.get("semantic") is not None:
            raise PydanticCustomError("annotation_semantic", "semantic is reserved and must be null.")
        if not isinstance(record.get(kind), dict):
            raise PydanticCustomError("annotation_content", "The annotation carries no content for its type.")
        try:
            # Measured as Postgres prints jsonb (", " and ": "), the size the table's check sees.
            size = len(json.dumps(record, allow_nan=False).encode("utf-8"))
        except ValueError as error:
            raise PydanticCustomError("annotation_invalid", "The annotation holds a value that is not JSON.") from error
        if size > MAX_RECORD_BYTES:
            raise PydanticCustomError("annotation_too_large", "The annotation exceeds 32 KiB.")
        return self

    def names(self, annotation_id: UUID) -> bool:
        """True when the record's own `id`, if it carries one, is the path's annotation id."""
        own = self.record.get("id")
        return own is None or str(own).lower() == str(annotation_id)

    @property
    def kind(self) -> str:
        return str(self.record["type"])

    @property
    def part_id(self) -> str:
        return str(self.record["anchor"]["partId"])

    @property
    def topology_digest(self) -> str | None:
        value = self.record["anchor"].get("topology")
        return value if isinstance(value, str) else None

    @property
    def entity(self) -> dict[str, Any] | None:
        value = self.record["anchor"].get("entity")
        return {"kind": value["kind"], "index": value["index"]} if isinstance(value, dict) else None

    @property
    def standard(self) -> str:
        return str(self.record.get("standard", "asme"))


class CadAnnotationRemove(BaseModel):
    model_config = ConfigDict(extra="forbid")

    expectedVersion: UUID = Field(description="The item's version the caller last read; a mismatch is 409.")

