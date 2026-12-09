"""The converter environment's fingerprint (add-converter-golden-gate, design Decision 21).

The sha256 of the canonical JSON of every installed conda package record (name, version, build), numpy's version and
installer, the C library's version and Python's. Package metadata only: it never imports OCC or numpy, so it runs at the
end of an image build. The converter's own source is not part of it: the gate and the deploy build the converter from
the same commit, and a change to it triggers the gate through the workflow's path filter.

    python scripts/converter_fingerprint.py [--expect FINGERPRINT] [--inputs]

With --expect (the pin's `converterFingerprint`, passed to the image build as CONVERTER_FINGERPRINT) it exits 1 and
names both values when they differ; without it, it prints a notice and passes (a local build).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import platform
import sys
from importlib import metadata
from pathlib import Path
from typing import Any


def conda_records(prefix: str | Path) -> list[dict[str, Any]]:
    records = []
    for path in sorted((Path(prefix) / "conda-meta").glob("*.json")):
        record = json.loads(path.read_text())
        if isinstance(record, dict) and record.get("name"):
            records.append({"name": record["name"], "version": record.get("version"), "build": record.get("build")})
    return sorted(records, key=lambda item: (item["name"], str(item["version"]), str(item["build"])))


def numpy_record() -> dict[str, Any] | None:
    try:
        distribution = metadata.distribution("numpy")
    except metadata.PackageNotFoundError:
        return None
    installer = (distribution.read_text("INSTALLER") or "").strip() or None
    return {"version": distribution.version, "installer": installer}


def fingerprint_inputs(prefix: str | Path = sys.prefix) -> dict[str, Any]:
    libc, libc_version = platform.libc_ver()
    return {
        "condaPackages": conda_records(prefix),
        "numpy": numpy_record(),
        "libc": f"{libc} {libc_version}".strip() or None,
        "python": platform.python_version(),
    }


def fingerprint(inputs: dict[str, Any]) -> str:
    return hashlib.sha256(json.dumps(inputs, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--expect", default="", help="the pinned fingerprint; empty means not checked")
    parser.add_argument("--prefix", default=sys.prefix, help="the conda prefix (default: this interpreter's)")
    parser.add_argument("--inputs", action="store_true", help="also print the fingerprint's inputs")
    args = parser.parse_args(argv)
    inputs = fingerprint_inputs(args.prefix)
    value = fingerprint(inputs)
    if args.inputs:
        print(json.dumps(inputs, indent=1, sort_keys=True))
    print(f"converter environment fingerprint: {value}")
    if not args.expect:
        print("notice: no CONVERTER_FINGERPRINT given, so the converter environment is not checked against the pin")
        return 0
    if args.expect != value:
        print(f"converter environment fingerprint mismatch: ci/converter-golden.json pins {args.expect}, "
              f"this image has {value}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
