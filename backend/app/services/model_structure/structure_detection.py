from __future__ import annotations

import logging
import re
from pathlib import Path

from app.services.model_structure.types import ExtractionLimits, StructureReport, TextScan

logger = logging.getLogger(__name__)

# Word boundaries keep PRODUCT( from matching PRODUCT_DEFINITION( / PRODUCT_CONTEXT( etc.
_NAUO_RE = re.compile(r"\bNEXT_ASSEMBLY_USAGE_OCCURRENCE\s*\(", re.IGNORECASE)
_PRODUCT_COUNT_RE = re.compile(r"\bPRODUCT\s*\(", re.IGNORECASE)
_PRODUCT_DEFINITION_RE = re.compile(r"\bPRODUCT_DEFINITION\s*\(", re.IGNORECASE)
# PRODUCT('id','name',...) — id and name are the first two args; '' escapes a quote.
_PRODUCT_IDENTITY_RE = re.compile(
    r"\bPRODUCT\s*\(\s*'((?:[^']|'')*)'\s*,\s*'((?:[^']|'')*)'", re.IGNORECASE
)
_FILE_SCHEMA_RE = re.compile(r"FILE_SCHEMA\s*\(\s*\(\s*'([^']*)'", re.IGNORECASE)


def _normalize_schema(raw: str | None) -> str | None:
    if not raw:
        return None
    upper = raw.upper()
    if "AP242" in upper:
        return "AP242"
    if "AUTOMOTIVE_DESIGN" in upper or "AP214" in upper:
        return "AP214"
    if "CONFIG_CONTROL_DESIGN" in upper or "AP203" in upper:
        return "AP203"
    return upper.split(" ")[0][:64]


def _unescape_step_string(value: str) -> str:
    return value.replace("''", "'")


def scan_step_text(step_path: Path) -> TextScan:
    """Tier-1 structure heuristic: count assembly-defining entities without loading OCC.

    Best-effort by design — entities split across lines are missed, which only degrades the
    heuristic counts and product-id capture, never the XCAF-confirmed verdict.
    """
    nauo = 0
    products = 0
    product_definitions = 0
    schema_raw: str | None = None
    product_ids: dict[str, str | None] = {}

    with step_path.open("r", encoding="latin-1", errors="ignore") as handle:
        for line in handle:
            nauo += len(_NAUO_RE.findall(line))
            products += len(_PRODUCT_COUNT_RE.findall(line))
            product_definitions += len(_PRODUCT_DEFINITION_RE.findall(line))
            if schema_raw is None:
                match = _FILE_SCHEMA_RE.search(line)
                if match:
                    schema_raw = match.group(1)
            for match in _PRODUCT_IDENTITY_RE.finditer(line):
                product_id = _unescape_step_string(match.group(1))
                name = _unescape_step_string(match.group(2))
                if name in product_ids and product_ids[name] != product_id:
                    product_ids[name] = None  # ambiguous: same name, conflicting ids
                else:
                    product_ids[name] = product_id

    return TextScan(
        nauo_count=nauo,
        product_count=products,
        product_definition_count=product_definitions,
        schema=_normalize_schema(schema_raw),
        product_ids=product_ids,
    )


def confirm_structure(shape_tool: object, root_labels: list[object]) -> bool:
    """Tier-2 verdict from the transferred XCAF document: any root that is an assembly (or
    carries components) means the file kept its structure. A lone compound of solids with no
    XCAF components is structurally flat — multiple solids are not components."""
    for label in root_labels:
        try:
            if shape_tool.IsAssembly(label) or shape_tool.NbComponents(label) > 0:
                return True
        except Exception:  # noqa: BLE001 - malformed labels must not break detection
            continue
    return False


def flattened_reason(scan: TextScan) -> str:
    if scan.nauo_count == 0 and scan.product_count <= 1:
        return (
            "single PRODUCT and no NEXT_ASSEMBLY_USAGE_OCCURRENCE — "
            "exported as a merged solid without assembly structure"
        )
    if scan.nauo_count == 0:
        return (
            f"{scan.product_count} PRODUCTs but no NEXT_ASSEMBLY_USAGE_OCCURRENCE — "
            "exported without assembly occurrences"
        )
    return (
        "STEP text declares assembly occurrences but none survived the CAD transfer — "
        "treating as flattened"
    )


def structured_report(scan: TextScan, counts: dict[str, int]) -> StructureReport:
    return StructureReport(
        has_model_structure=True,
        reason=(
            f"assembly structure detected: {counts.get('unique_geometries', 0)} unique "
            f"geometries across {counts.get('instances', 0)} instances"
        ),
        schema=scan.schema,
        counts=counts,
    )


def flattened_report(scan: TextScan) -> StructureReport:
    return StructureReport(
        has_model_structure=False,
        reason=flattened_reason(scan),
        schema=scan.schema,
        counts={"components": 0, "instances": 0, "unique_geometries": 0},
    )


def detect_structure(
    step_path: Path, *, limits: ExtractionLimits | None = None
) -> StructureReport:
    """Standalone structured-vs-flattened verdict with counts (loads the document itself).

    `extract_model_structure` performs the same steps against a single shared document load; this
    entrypoint exists for callers that only need the report.
    """
    from app.services.model_structure.xcaf_traversal import (
        free_shape_labels,
        read_xcaf_document,
        traverse_model_structure,
    )

    scan = scan_step_text(step_path)
    xcaf = read_xcaf_document(step_path)
    roots = free_shape_labels(xcaf.shape_tool)
    if not confirm_structure(xcaf.shape_tool, roots):
        return flattened_report(scan)

    traversal = traverse_model_structure(
        xcaf.shape_tool,
        xcaf.color_tool,
        product_ids=scan.product_ids,
        limits=limits or ExtractionLimits(),
    )
    return structured_report(scan, traversal.counts)
