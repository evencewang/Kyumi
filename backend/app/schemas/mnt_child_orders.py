"""The shared MNT child order per parent definition (01f-order).

A project editor arranges a parent's child nodes in the Master Node Tree's
"On the stage" menu; every reader of the project sees that order on the rail,
the canvas and the menu. The order is the parent's child usage ids, first to
last. It is a display order only: `assembly_usages.sort_order` (the assembly
order, revision-significant) is never touched.
"""

from __future__ import annotations

from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


MAX_CHILD_ORDER_LENGTH = 5000


class MntChildOrder(BaseModel):
    """One parent's stored order: its child usage ids, first to last."""

    model_config = ConfigDict(extra="forbid")

    parent_part_id: UUID
    usage_ids: list[UUID]


class MntChildOrders(BaseModel):
    """Every stored order in the project; parents without one are absent."""

    model_config = ConfigDict(extra="forbid")

    orders: list[MntChildOrder]


class SaveMntChildOrderCommand(BaseModel):
    """The only accepted PUT body: the whole list, replacing any stored one."""

    model_config = ConfigDict(extra="forbid")

    usage_ids: list[UUID] = Field(min_length=1, max_length=MAX_CHILD_ORDER_LENGTH)
