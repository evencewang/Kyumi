from __future__ import annotations

import threading
from pathlib import Path

from app.core.constants import ErrorCode
from app.core.errors import ProcessingError

# OCC STEP writing consults process-global Interface_Static state. We never mutate those
# knobs (the default AP214 schema already carries color/name), but writes are serialized
# anyway so concurrent extractions cannot interleave inside the writer while the flat
# display/proxy flow reads STEP in parallel.
_STEP_WRITE_LOCK = threading.Lock()


def export_component_step(label: object, work_dir: Path, stem: str) -> bytes:
    """Write one unique component as its own STEP file (the re-processable source of truth).

    Transfers the component's (referred) label straight from the source XCAF document via
    STEPCAFControl_Writer, which keeps names and colors — STEPControl_Writer would drop both.
    """
    from OCC.Core.IFSelect import IFSelect_RetDone
    from OCC.Core.STEPCAFControl import STEPCAFControl_Writer

    step_path = work_dir / f"{stem}.step"
    try:
        with _STEP_WRITE_LOCK:
            writer = STEPCAFControl_Writer()
            writer.SetColorMode(True)
            writer.SetNameMode(True)
            if writer.Transfer(label) is False:
                raise ProcessingError(
                    ErrorCode.ASSEMBLY_EXTRACTION_FAILED,
                    f"Per-component STEP transfer failed for '{stem}'.",
                )
            status = writer.Write(str(step_path))
            if status != IFSelect_RetDone or not step_path.exists():
                raise ProcessingError(
                    ErrorCode.ASSEMBLY_EXTRACTION_FAILED,
                    f"Per-component STEP write failed for '{stem}'.",
                )
        data = step_path.read_bytes()
    finally:
        step_path.unlink(missing_ok=True)

    if not data:
        raise ProcessingError(
            ErrorCode.ASSEMBLY_EXTRACTION_FAILED,
            f"Per-component STEP export for '{stem}' produced an empty payload.",
        )
    return data
