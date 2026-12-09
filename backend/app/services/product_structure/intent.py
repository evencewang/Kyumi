"""Closed typed Product Structure intent and its canonical fingerprint.

Every command — new route, legacy adapter, or future importer — normalizes to
one ordered list of these items before planning. The set of kinds is closed:
an unknown kind is a contract error, never a permissively deserialized blob.
The Rebuild keeps five: create a definition, place it, pin a place to one of
its revisions, move a place, remove a place (contract section 4.1). The
retired `duplicate`, `replace`, `edit_usage`, `reorder` and `archive` are
history a stored operation may still name, never a command.

The canonical fingerprint is the idempotency comparator: the same actor/key
with the same fingerprint replays the stored operation, a different
fingerprint on the same key is a conflict. It is computed over a canonical
JSON encoding — sorted keys, no whitespace, stable item order — so two
requests that mean the same thing hash the same regardless of transport
formatting.
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass, field, fields, is_dataclass
from typing import Literal, Union
from uuid import UUID


# One server-side cap for heterogeneous batches; the planner rejects larger
# intents outright rather than truncating them.
MAX_OPERATION_ITEMS = 50


SourceKind = Literal["manual", "model_structure"]


@dataclass(frozen=True, slots=True)
class DefinitionSourceProvenance:
    """Origin metadata for one Kyumi definition, never its identity.

    A model-structure importer allocates a fresh `definition_id`; parser and
    manifest keys remain here solely so the resulting Part can be traced back
    to the source STEP extraction. Manual commands may state their origin
    explicitly without manufacturing external identifiers.
    """

    source_kind: SourceKind
    source_file_version_id: UUID | None = None
    source_manifest_version: int | None = None
    external_definition_key: str | None = None


@dataclass(frozen=True, slots=True)
class UsageSourceProvenance:
    """Origin metadata for one placement, distinct from its Kyumi usage ID."""

    source_kind: SourceKind
    source_file_version_id: UUID | None = None
    source_manifest_version: int | None = None
    external_usage_key: str | None = None
    external_occurrence_path: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class RelatedFileIntent:
    """One related file a new node is born with (R336)."""

    file_version_id: UUID
    classification: str


@dataclass(frozen=True, slots=True)
class CreateDefinitionItem:
    kind: Literal["create_definition"]
    name: str
    definition_kind: Literal["part", "assembly"]
    # Pre-allocated by the caller so create-and-place can reference the new
    # definition from a later item in the same intent.
    definition_id: UUID
    file_ids: tuple[UUID, ...] = ()
    provenance: DefinitionSourceProvenance | None = None
    part_number: str | None = None
    # The number the node is born at (R334): 1 unless the creator named
    # another. Earlier numbers never existed.
    starting_revision: int = 1
    # The related files it is born with, on its first revision (R336).
    related: tuple[RelatedFileIntent, ...] = ()


@dataclass(frozen=True, slots=True)
class PlaceItem:
    kind: Literal["place"]
    parent_part_id: UUID
    child_part_id: UUID
    # Pre-allocated stable identity for the new usage.
    usage_id: UUID
    occurrence_name: str | None = None
    reference_designator: str | None = None
    local_transform: tuple[float, ...] | None = None
    sort_order: int | None = None
    provenance: UsageSourceProvenance | None = None
    # The revision this place shows (R249, R250); None follows the latest.
    pinned_release_node_id: UUID | None = None


@dataclass(frozen=True, slots=True)
class PinItem:
    """"Use revision…": the place shows one released revision of its node, or
    follows the latest again when `pinned_release_node_id` is None (R252,
    R253). The node's revisions are untouched (principle 1)."""

    kind: Literal["pin"]
    usage_id: UUID
    expected_row_version: int
    pinned_release_node_id: UUID | None = None


@dataclass(frozen=True, slots=True)
class MoveItem:
    kind: Literal["move"]
    usage_id: UUID
    destination_parent_part_id: UUID
    expected_row_version: int


@dataclass(frozen=True, slots=True)
class RemoveItem:
    """Remove one place. At the node's last place the node goes with every
    child placed nowhere else (R76, R112, R143, R213, R243)."""

    kind: Literal["remove"]
    usage_id: UUID
    expected_row_version: int


OperationItem = Union[
    CreateDefinitionItem,
    PlaceItem,
    PinItem,
    MoveItem,
    RemoveItem,
]

# Kinds a stored operation may name that no command takes any more.
RETIRED_ITEM_KINDS = frozenset({"duplicate", "replace", "edit_usage", "reorder", "archive"})


# The action each item kind demands; a batch requires the union.
REQUIRED_ACTIONS: dict[str, tuple[str, ...]] = {
    "create_definition": ("part.create",),
    "place": ("part.place",),
    "pin": ("part.edit_usage",),
    "move": ("part.move",),
    "remove": ("part.remove",),
}


def _canonical_value(value: object) -> object:
    if isinstance(value, UUID):
        return str(value)
    if isinstance(value, tuple):
        return [_canonical_value(item) for item in value]
    if is_dataclass(value) and not isinstance(value, type):
        return {
            item.name: _canonical_value(getattr(value, item.name))
            for item in fields(value)
        }
    return value


def canonical_items(items: tuple[OperationItem, ...]) -> list[dict[str, object]]:
    """The stable JSON-ready encoding of an ordered intent."""
    encoded: list[dict[str, object]] = []
    for item in items:
        record: dict[str, object] = {}
        for name in item.__dataclass_fields__:
            value = getattr(item, name)
            # New optional fields must not change the fingerprint of stored
            # legacy operations or manual commands that omit them.
            if name in {"provenance", "part_number", "pinned_release_node_id"} and value is None:
                continue
            # The create window's two new keys (R334, R336): a command that
            # names neither encodes as it did before they existed, so a stored
            # operation replays against the same fingerprint.
            if name == "starting_revision" and value == 1:
                continue
            if name == "related" and not value:
                continue
            record[name] = _canonical_value(value)
        encoded.append(record)
    return encoded


def intent_fingerprint(items: tuple[OperationItem, ...]) -> str:
    """The canonical identity of WHAT was requested — the idempotency
    comparator. Deliberately epoch-free: a lost-response retry arrives after
    the commit advanced the epoch, and it must replay, not conflict."""
    payload = json.dumps(
        {"items": canonical_items(items)},
        sort_keys=True,
        separators=(",", ":"),
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def request_fingerprint(
    items: tuple[OperationItem, ...],
    *,
    captured_epoch: int,
) -> str:
    """The plan fingerprint binding intent AND captured structure — what
    preview hands to execute so a plan computed against one epoch cannot be
    submitted against another."""
    payload = json.dumps(
        {"epoch": captured_epoch, "items": canonical_items(items)},
        sort_keys=True,
        separators=(",", ":"),
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


@dataclass(frozen=True, slots=True)
class OperationBlocker:
    """One stable reason the plan cannot execute."""

    code: str
    # Only identifiers the caller already supplied or is authorized to see.
    part_id: UUID | None = None
    usage_id: UUID | None = None


@dataclass(frozen=True, slots=True)
class AffectedParent:
    parent_part_id: UUID
    # None when the parent definition is created in this same operation: it
    # has no release to precondition on, and the executor resolves the
    # baseline it mints before writing the structural revision.
    expected_release_id: UUID | None


@dataclass(frozen=True, slots=True)
class PlannedMutation:
    """One usage-level effect the executor will apply, in item order."""

    kind: str
    usage_id: UUID | None
    parent_part_id: UUID | None = None
    child_part_id: UUID | None = None
    payload: dict[str, object] = field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class PlannedRemoval:
    """What one `remove` takes with it.

    At the node's last place (`is_last_place`) the node is tombstoned with
    every descendant whose live places all hang under removed nodes;
    `kept_part_ids` are the children of removed nodes that live on elsewhere
    (R76, R243). Anywhere else only the one place goes.
    """

    usage_id: UUID
    part_id: UUID
    is_last_place: bool
    deleted_part_ids: tuple[UUID, ...] = ()
    kept_part_ids: tuple[UUID, ...] = ()

    @property
    def removed_part_ids(self) -> tuple[UUID, ...]:
        """The node and its deleted children: whose drafts, asks and threads go."""
        return (self.part_id, *self.deleted_part_ids) if self.is_last_place else ()


@dataclass(frozen=True, slots=True)
class OperationPlan:
    items: tuple[OperationItem, ...]
    mutations: tuple[PlannedMutation, ...]
    affected_parents: tuple[AffectedParent, ...]
    required_actions: tuple[str, ...]
    captured_usage_versions: dict[UUID, int]
    blockers: tuple[OperationBlocker, ...]
    fingerprint: str
    removals: tuple[PlannedRemoval, ...] = ()

    @property
    def is_executable(self) -> bool:
        return not self.blockers


def item_from_payload(item_kind: str, payload: dict[str, object]) -> OperationItem:
    """Rebuild one typed item from its stored canonical payload.

    The inverse of `canonical_items` for exactly the closed kinds; unknown
    kinds raise rather than deserialize permissively.
    """

    def _uuid(name: str) -> UUID:
        return UUID(str(payload[name]))

    def _opt(name: str) -> str | None:
        value = payload.get(name)
        return None if value is None else str(value)

    def _array(record: dict[str, object], name: str) -> list[object]:
        value = record.get(name, [])
        if not isinstance(value, list):
            raise ValueError(f"{name} must be an array")
        return value

    def _integer(record: dict[str, object], name: str) -> int:
        value = record[name]
        if isinstance(value, bool) or not isinstance(value, (int, str)):
            raise ValueError(f"{name} must be an integer")
        return int(value)

    def _source_kind(record: dict[str, object]) -> SourceKind:
        value = str(record.get("source_kind"))
        if value not in {"manual", "model_structure"}:
            raise ValueError(f"unknown Product Structure source kind: {value}")
        return value  # type: ignore[return-value]

    def _definition_provenance() -> DefinitionSourceProvenance | None:
        value = payload.get("provenance")
        if value is None:
            return None
        if not isinstance(value, dict):
            raise ValueError("definition provenance must be an object")
        return DefinitionSourceProvenance(
            source_kind=_source_kind(value),
            source_file_version_id=(
                UUID(str(value["source_file_version_id"]))
                if value.get("source_file_version_id") is not None
                else None
            ),
            source_manifest_version=(
                _integer(value, "source_manifest_version")
                if value.get("source_manifest_version") is not None
                else None
            ),
            external_definition_key=(
                str(value["external_definition_key"])
                if value.get("external_definition_key") is not None
                else None
            ),
        )

    def _usage_provenance() -> UsageSourceProvenance | None:
        value = payload.get("provenance")
        if value is None:
            return None
        if not isinstance(value, dict):
            raise ValueError("usage provenance must be an object")
        path = _array(value, "external_occurrence_path")
        return UsageSourceProvenance(
            source_kind=_source_kind(value),
            source_file_version_id=(
                UUID(str(value["source_file_version_id"]))
                if value.get("source_file_version_id") is not None
                else None
            ),
            source_manifest_version=(
                _integer(value, "source_manifest_version")
                if value.get("source_manifest_version") is not None
                else None
            ),
            external_usage_key=(
                str(value["external_usage_key"])
                if value.get("external_usage_key") is not None
                else None
            ),
            external_occurrence_path=tuple(str(entry) for entry in path),
        )

    if item_kind == "create_definition":
        return CreateDefinitionItem(
            kind="create_definition",
            name=str(payload["name"]),
            definition_kind=str(payload["definition_kind"]),  # type: ignore[arg-type]
            definition_id=_uuid("definition_id"),
            file_ids=tuple(UUID(str(v)) for v in _array(payload, "file_ids")),
            provenance=_definition_provenance(),
            part_number=_opt("part_number"),
            starting_revision=int(payload.get("starting_revision") or 1),
            related=tuple(
                RelatedFileIntent(
                    file_version_id=UUID(str(row["file_version_id"])),
                    classification=str(row["classification"]),
                )
                for row in _array(payload, "related")
            ),
        )
    if item_kind == "place":
        transform = (
            None
            if payload.get("local_transform") is None
            else _array(payload, "local_transform")
        )
        return PlaceItem(
            kind="place",
            parent_part_id=_uuid("parent_part_id"),
            child_part_id=_uuid("child_part_id"),
            usage_id=_uuid("usage_id"),
            occurrence_name=_opt("occurrence_name"),
            reference_designator=_opt("reference_designator"),
            local_transform=(
                tuple(float(str(v)) for v in transform)
                if transform is not None
                else None
            ),
            sort_order=(
                _integer(payload, "sort_order")
                if payload.get("sort_order") is not None
                else None
            ),
            provenance=_usage_provenance(),
            pinned_release_node_id=(
                _uuid("pinned_release_node_id")
                if payload.get("pinned_release_node_id") is not None
                else None
            ),
        )
    if item_kind == "pin":
        return PinItem(
            kind="pin",
            usage_id=_uuid("usage_id"),
            expected_row_version=_integer(payload, "expected_row_version"),
            pinned_release_node_id=(
                _uuid("pinned_release_node_id")
                if payload.get("pinned_release_node_id") is not None
                else None
            ),
        )
    if item_kind == "move":
        return MoveItem(
            kind="move",
            usage_id=_uuid("usage_id"),
            destination_parent_part_id=_uuid("destination_parent_part_id"),
            expected_row_version=_integer(payload, "expected_row_version"),
        )
    if item_kind == "remove":
        return RemoveItem(
            kind="remove",
            usage_id=_uuid("usage_id"),
            expected_row_version=_integer(payload, "expected_row_version"),
        )
    raise ValueError(f"unknown Product Structure item kind: {item_kind}")
