"""GET /v1/files/{file_version_id}/cad-bundle (cad-lab-port-v2 3.3b; design.md D5 "The read", CC18).

Field names are camelCase on purpose: they are the wire contract shared with kyumi-app's viewer host, not a
projection of a table. The retained pack (retained.pack) is never part of this response; neither are entities,
topology or a legacy frame (the lab bundle has none).
"""

from __future__ import annotations

from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

# `preparing`: nothing to show yet (no bundle; a build queued or running). `ready`: the bundle of the current
# converter. `stale`: a bundle of an older converter, still served while a rebuild is queued, running or has
# failed (R2-12A). `failed`: no bundle and the last build failed. `unsupported`: not a project STEP file.
CadBundleReadStatus = Literal["preparing", "ready", "stale", "failed", "unsupported"]


class CadBundleFileLinkV1(BaseModel):
    url: str = Field(description="A short-lived signed link.")
    byteLength: int = Field(ge=0)


class CadBundleCapabilitiesV1(BaseModel):
    contractVersion: int = 1
    operations: list[str] = Field(
        default_factory=list,
        description="The lab's measuring operations enabled for "
        "POST /v1/files/{file_version_id}/cad-bundle/queries; empty while geometry queries are disabled.",
    )


class CadBundleUnitsV1(BaseModel):
    """What the STEP header says (R3-6A, L39): the starting values for a file the person has not set
    (L46); null where the header has none."""

    length: str | None = Field(default=None, description="The header's length unit name, as the lab reads it (e.g. millimetre).")
    authorSystem: str | None = Field(default=None, description="The header's originating system.")


class CadBundleErrorV1(BaseModel):
    code: str
    message: str


class CadBundleProgressV1(BaseModel):
    """The indexing progress of a running first build whose view is published (publish-cad-view-before-index, design
    Decision 6): the parts indexed, the parts in all, and the share of the index work done."""

    generation: str = Field(description="The running attempt, as opaque text: it differs for every new attempt, so "
                            "a client starts its bar again when it changes.")
    done: int = Field(ge=0, description="The parts whose index is made.")
    total: int = Field(ge=0, description="The parts of the model.")
    fraction: float = Field(ge=0, le=1, description="The share of the index work done, weighted by size; 1 only "
                            "when every part is indexed.")


class CadBundleRetryV1(BaseModel):
    """The answer to Retry (cad-lab-port-v2 3.7, CC24): a new conversion is queued."""

    model_config = ConfigDict(extra="forbid")

    status: Literal["pending"] = "pending"


class CadBundleReadV1(BaseModel):
    fileVersionId: UUID
    status: CadBundleReadStatus
    bundleDigest: str | None = Field(default=None, description="The lab bundle id served, when one is.")
    exactDigest: str | None = Field(
        default=None,
        description="The served bundle's exact digest (sha256 hex of its manifest's part records); "
        "null when nothing is served or the bundle has none.",
    )
    display: CadBundleFileLinkV1 | None = Field(default=None, description="The lab's display file (display.bin.gz).")
    thumbnail: CadBundleFileLinkV1 | None = Field(default=None, description="thumbnail.png, once made (card 3.8).")
    # deliver-cad-deviation-sidecar (design Decision 5): additive, so an older client ignores it.
    deviation: CadBundleFileLinkV1 | None = Field(
        default=None,
        description="The served bundle's deviation sidecar (deviation.json: each non-analytic face's measured "
        "drawn-mesh deviation), signed with the display link's lifetime; null when nothing is served, the served "
        "bundle has no sidecar or its link could not be issued.",
    )
    compression: Literal["gzip"] = "gzip"
    capabilities: CadBundleCapabilitiesV1 = Field(default_factory=CadBundleCapabilitiesV1)
    units: CadBundleUnitsV1 | None = None
    error: CadBundleErrorV1 | None = None
    # long-poll-cad-bundle-read (design Decision 1): additive, so an older client ignores them.
    stateVersion: int | None = Field(
        default=None, ge=0,
        description="The bundle record's state version: it changes whenever the record's read-visible state "
        "changes (a build queued, claimed, completed, failed or requeued), never on a lease renewal. Pass it back "
        "as `after` to wait for the next change. Null when the file version has no bundle record.",
    )
    waitedMs: int | None = Field(
        default=None, ge=0,
        description="How many milliseconds this read was held waiting for a change: 0 when it asked to wait and "
        "was answered at once; null when it did not ask to wait.",
    )
    readyAgeMs: int | None = Field(
        default=None, ge=0,
        description="On a ready answer, the milliseconds since the served bundle's build completed, by the "
        "database clock; null on every other answer and while a rebuild is queued or running.",
    )
    # publish-cad-view-before-index (design Decision 6; AUTHORING C4): additive, so an older client ignores them.
    # The status vocabulary is unchanged: a viewable build still answers `preparing`.
    view: CadBundleFileLinkV1 | None = Field(
        default=None,
        description="The view display of a running first build (view.bin.gz: the final drawing without the index), "
        "signed with the display link's lifetime. Set only on a preparing answer whose running build has stored "
        "its view; `bundleDigest` and `units` are then the view's and `display` stays null. Null on every other "
        "answer, and when its link could not be issued.",
    )
    progress: CadBundleProgressV1 | None = Field(
        default=None,
        description="The running attempt's indexing progress. Only beside `view`; null until the build reports one.",
    )
    viewEqualsFinal: bool | None = Field(
        default=None,
        description="On an answer that serves a bundle: whether the view its build published drew exactly this "
        "bundle (false: a client showing that view loads the display in full). Null when nothing is served, and "
        "for a bundle whose build published no view.",
    )
