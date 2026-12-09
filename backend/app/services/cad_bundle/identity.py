"""The lab bundle's identity as the API sees it (cad-lab-port-v2 3.2a; design.md D5 Identity, CC19).

The bundle id is the lab's (`kyumi_cad_service.geometry.identity()`, the sha256 of the lab contract) and
`cad_bundles.digest_inputs` holds that contract. Of Evence's identity.py only `is_stale`'s shape is kept: the API
compares a stored contract with the current basis on the five keys R2-12A and CC19 name. `current_basis()` reads the
installed converter's declared output identity, `kyumi_cad_service.basis` (decouple-cad-bundle-identity, plan S1.2),
never its package version; without the converter the basis is unknown and nothing is stale.
"""

from __future__ import annotations

import functools
import hashlib
import json
from collections.abc import Mapping
from typing import Any

# The contract keys a difference on which makes a stored bundle stale (reconvert on next open, keep serving).
STALENESS_KEYS = ("converterVersion", "schemaVersion", "kernelPackages", "kernelBuilds", "settings")


def canonical_json(value: Any) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), default=str).encode()


def basis_hash(basis: Mapping[str, Any], *extra: str) -> str:
    """A stable hash of the basis (and any extra words), for deterministic operation ids."""
    return hashlib.sha256(canonical_json({"basis": dict(basis), "extra": list(extra)})).hexdigest()


@functools.lru_cache(maxsize=1)
def current_basis() -> dict[str, Any]:
    """The running converter's contract basis, from its declared output identity (`kyumi_cad_service.basis`,
    an OCC-free module; plan S1.2): `converterVersion` (`CONVERTER_OUTPUT_VERSION`, never the package version
    and never the development source hash), `schemaVersion`, the kernel's exact packages and builds (read from
    conda-meta beside the imported `OCC` package, without loading the kernel) and the settings keys the basis
    compares (the angle; the linear deflection is per model). Unknown (empty) when the converter, its basis
    module or the kernel records are absent, and then nothing is stale."""
    try:
        from kyumi_cad_service import basis
        from kyumi_cad_service.kernel import kernel_builds, kernel_packages
    except Exception:  # noqa: BLE001 - no converter, no basis module, or no kernel beside it
        return {}
    try:
        return {
            "converterVersion": basis.CONVERTER_OUTPUT_VERSION,
            "schemaVersion": basis.SCHEMA,
            "kernelPackages": kernel_packages(),
            "kernelBuilds": kernel_builds(),
            "settings": {"angularDeflection": basis.ANGULAR_DEFLECTION},
        }
    except Exception:  # noqa: BLE001 - the kernel records are not readable here
        return {}


def is_stale(stored_inputs: Mapping[str, Any] | None, basis: Mapping[str, Any]) -> bool:
    """Whether a stored contract differs from the basis on any staleness key. An unknown (empty) basis makes
    nothing stale; a stored contract that is missing or not an object is stale once a basis is known."""
    if not basis:
        return False
    if not isinstance(stored_inputs, Mapping):
        return True
    for key in STALENESS_KEYS:
        if key == "settings":
            stored, wanted = stored_inputs.get("settings"), basis.get("settings")
            if not isinstance(wanted, Mapping):
                if stored != wanted:
                    return True
                continue
            # The stored settings carry the model's own linear deflection too; only the basis's keys count.
            if not isinstance(stored, Mapping) or any(stored.get(name) != value for name, value in wanted.items()):
                return True
        elif stored_inputs.get(key) != basis.get(key):
            return True
    return False


def contract_current(stored_inputs: Mapping[str, Any] | None, basis: Mapping[str, Any] | None = None) -> bool:
    """Whether a stored contract is one the viewer module can decode: it carries the lab's keys and, when the
    basis knows a schemaVersion, the same one. A bundle of another schema is never served (design Decision 2
    of serve-previous-cad-bundles, kept)."""
    if not isinstance(stored_inputs, Mapping) or any(key not in stored_inputs for key in STALENESS_KEYS):
        return False
    if basis and "schemaVersion" in basis:
        return stored_inputs.get("schemaVersion") == basis["schemaVersion"]
    return True
