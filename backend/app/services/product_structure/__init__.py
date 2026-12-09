"""Pure rules and shared vocabulary for the normalized Product Structure.

The reusable-structure program separates three identities that the legacy tree
conflates:

- A **Part definition** (`parts` row) owns name, part number, files, comments,
  locks, releases, and one version history. It is reusable: zero, one, or many
  placements may reference it.
- An **Assembly Usage** (`assembly_usages` row) is one direct physical
  placement of a child definition inside an Assembly definition, with stable
  identity and placement-local metadata (reference designator, transform,
  order).
- An **Occurrence Path** is the ordered tuple of usage IDs from a project's
  explicit root to one rendered Product Tree row. It is a derived read concept
  — never stored — because one definition can expand into many occurrences
  without duplicating its lifecycle.

Like `app.services.part_tree`, everything in this package is a function over
loaded rows: no database, no SQLAlchemy, no FastAPI. Repository adapters load
transactionally consistent snapshots and writers consume the results.

The legacy `parts.parent_part_id` tree is kept equivalent to the usages until
a project needs multiplicity; `authority` owns that one-way decision.
"""

from app.services.product_structure.types import (
    IDENTITY_TRANSFORM,
    OccurrencePath,
    RootRecord,
    UsageRecord,
    UsageSnapshotRecord,
)

__all__ = [
    "IDENTITY_TRANSFORM",
    "OccurrencePath",
    "RootRecord",
    "UsageRecord",
    "UsageSnapshotRecord",
]
