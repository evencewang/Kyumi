"""The drawing thumbnail read (cad-lab-port-v2 card 3.8d, the backend half of 4.14b; 58.15 A): the
same shape the bundle read serves a model's thumbnail in (`thumbnail: {url, byteLength}`), for a
drawing file version (a PDF or an image)."""
from __future__ import annotations

from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field

DrawingThumbnailStatus = Literal["preparing", "ready", "failed", "unsupported"]


class DrawingThumbnailLinkV1(BaseModel):
    url: str = Field(description="A short-lived signed link to thumbnail.png.")
    byteLength: int = Field(ge=0)


class DrawingThumbnailReadV1(BaseModel):
    fileVersionId: UUID
    status: DrawingThumbnailStatus = Field(description=(
        "ready: the drawing's processing has finished; `thumbnail` is the link when a picture was made (a "
        "reprocess keeps the previous picture served) and null when the render was skipped. preparing: queued, "
        "running or not started. failed: the last processing failed and no picture exists. unsupported: the "
        "file version is not a drawing (not a PDF or an image)."
    ))
    thumbnail: DrawingThumbnailLinkV1 | None = Field(
        default=None, description="thumbnail.png, once made: the first page fitted into a 512 px square."
    )
