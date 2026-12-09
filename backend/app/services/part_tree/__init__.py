"""Pure rules over a project's Part hierarchy.

No database, no SQLAlchemy, no FastAPI — every function here takes loaded rows
and returns data. That is deliberate: the working set is tens to hundreds of
Parts, so structure resolution is cheap in memory, and these rules have changed
several times already. In Python they are readable, unit-testable against dict
fixtures, and visible in a stack trace when they go wrong.

The database keeps what it must enforce against any code path — at most one root
per project, a parent that is an assembly in the same project, no cycles — as
constraints and guard triggers that only raise.
"""

from app.services.part_tree.build import build_tree


__all__ = ["build_tree"]
