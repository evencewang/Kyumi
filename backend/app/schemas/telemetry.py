"""POST /v1/telemetry/cad-open (long-poll-cad-bundle-read, design Decision 9; A1 approved 2026-10-02).

`CadOpenTimingV1` is the duration-only timing summary of one CAD model open, sent once per open by kyumi-app
(`src/features/_shared/lib/cad-open-summary.ts`): durations in whole milliseconds, three flags and a coarse
size. It holds no user, organization, project or file identifier, and no name, link or file content; any
other field is refused.
"""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

MAX_BODY_BYTES = 4096
MAX_DURATION_MS = 3_600_000
MAX_DISPLAY_MB = 4_096

DurationMs = Annotated[int, Field(ge=0, le=MAX_DURATION_MS)]


class CadOpenDurationsV1(BaseModel):
    """From the open's `requested` mark to each `kyumi.cad.open.*` mark it reached; a mark not reached is
    left out."""

    model_config = ConfigDict(extra="forbid")

    readyDetected: DurationMs | None = None
    readAnswered: DurationMs | None = None
    displayFetched: DurationMs | None = None
    decoded: DurationMs | None = None
    firstFrame: DurationMs | None = None


class CadOpenTimingV1(BaseModel):
    model_config = ConfigDict(extra="forbid")

    path: Literal["import", "reopen"]
    completed: bool = Field(description="The open reached its first frame.")
    hidden: bool = Field(description="The tab was hidden at some time while the open ran.")
    interrupted: bool = Field(description="The page went before the open finished.")
    durationsMs: CadOpenDurationsV1
    readyAgeMs: DurationMs | None = Field(
        default=None, description="The bundle read's `readyAgeMs` on the read that answered ready.")
    displayMb: Annotated[int, Field(ge=0, le=MAX_DISPLAY_MB)] | None = Field(
        default=None, description="The display file's size in whole megabytes (10^6 bytes).")
