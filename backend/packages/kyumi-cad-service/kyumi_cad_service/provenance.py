"""Converter provenance, kept outside the identity (S1.2; add-converter-golden-gate design Decision 15).

The source implementation hash and a fingerprint of the native environment, so "same bundle id, different bytes" can
be traced. Standard library only: a process that never loads the kernel can read it (restapi
drain-cad-worker-on-shutdown records {implementationHash, environmentFingerprint} in the build receipt). None of it
enters `basis`, the bundle contract, the bundle id or any output byte.
"""

import hashlib
import json
import os
import platform
import sys
from importlib import metadata
from pathlib import Path

PACKAGE = Path(__file__).parent


def implementation_hash():
    """Converter source identity on a development machine (geometry.dev_source_hash). It keys cached bundles there,
    never per-part topology digests. The same files in the same order as before it moved here from geometry.py."""
    return hashlib.sha256(
        (PACKAGE / "geometry.py").read_bytes()
        + (PACKAGE / "convert.py").read_bytes()
        + (PACKAGE / "resolver.py").read_bytes()
        + (PACKAGE / "references.py").read_bytes()
        + (PACKAGE / "part_geometry.py").read_bytes()
        + (PACKAGE / "display_format.py").read_bytes()
        + b"".join(path.read_bytes() for path in sorted(PACKAGE.glob("xcaf*.py")))
    ).hexdigest()[:16]


def _conda_record(name):
    """{version, build} of the one conda package record named `name` in this interpreter's prefix, or None."""
    for path in sorted((Path(sys.prefix) / "conda-meta").glob(f"{name}-*.json")):
        try:
            record = json.loads(path.read_text())
        except (OSError, ValueError):
            continue
        if isinstance(record, dict) and record.get("name") == name:
            return {"version": record.get("version"), "build": record.get("build")}
    return None


def _package(name):
    """A package's version and build from its conda record, else its pip metadata, else None. Never imports it."""
    record = _conda_record(name)
    if record is not None:
        return {**record, "installer": "conda"}
    try:
        return {"version": metadata.version(name), "build": None, "installer": "pip"}
    except metadata.PackageNotFoundError:
        return None


def native_environment():
    """What the converter's bytes could depend on outside the identity: Python's patch level, numpy's and TBB's
    version and build, the C library and any OCCT resource override (CSF_* variables)."""
    libc, libc_version = platform.libc_ver()
    return {
        "python": platform.python_version(),
        "numpy": _package("numpy"),
        "tbb": _package("tbb"),
        "libc": f"{libc} {libc_version}".strip() or None,
        "csf": {key: value for key, value in sorted(os.environ.items()) if key.startswith("CSF_")},
    }


def environment_fingerprint(environment=None):
    """sha256 of the canonical JSON of native_environment()."""
    environment = native_environment() if environment is None else environment
    return hashlib.sha256(json.dumps(environment, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
