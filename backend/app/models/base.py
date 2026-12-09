from __future__ import annotations

from sqlalchemy import MetaData
from sqlalchemy.orm import DeclarativeBase


class Base(DeclarativeBase):
    """Schema-faithful base for backend-owned relational models."""

    metadata = MetaData(schema="public")
