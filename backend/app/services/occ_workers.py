"""Child-process entry points for OCC work (see occ_subprocess.py).

These are the only functions run_in_occ_subprocess targets. They execute in a spawned
child interpreter, so this module is re-imported there: keep it import-light (no
fastapi, no supabase, no OCC at module level) and keep every heavy import inside the
function bodies. In particular it must never import app.services.model_structure_extraction
or app.main — those drag the supabase client and the whole API into every worker.

Inputs and outputs cross a pickle boundary: paths travel as strings, options/settings
as their plain dataclass/attribute forms, and results as bytes-bearing dataclasses
with no live OCC handles.
"""

from __future__ import annotations

from pathlib import Path
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from app.core.config import Settings
    from app.services.model_structure import ModelStructureExtraction
    from app.services.model_structure.types import ExtractionOptions
    from app.services.processing import ProcessedArtifacts


def run_flat_processing(
    input_path: str, job_id: str, settings: Settings
) -> ProcessedArtifacts:
    """The flat display/proxy pipeline body. ProcessingService holds only Settings, so
    constructing it here is exactly the parent's service minus the API process around
    it; ProcessingArtifact is plain bytes and pickles back to the parent as-is, and
    ProcessedArtifacts carries the stage timings beside them."""
    from app.services.processing import ProcessingService

    return ProcessingService(settings)._process_upload_sync(Path(input_path), job_id)


def run_model_structure_extraction(
    step_path: str, file_version_id: str, options: ExtractionOptions
) -> ModelStructureExtraction:
    """The assembly extraction body. The returned ModelStructureExtraction is the parent's
    existing contract except the per-geometry OCC handles (label/shape) are nulled —
    they are live SWIG pointers, meaningless outside this process and unpicklable;
    the parent's _persist and status writes only ever read bytes and plain fields."""
    from app.services.model_structure import extract_model_structure

    extraction = extract_model_structure(
        Path(step_path), file_version_id=file_version_id, options=options
    )
    for geometry in extraction.geometries:
        geometry.label = None
        geometry.shape = None
    return extraction
