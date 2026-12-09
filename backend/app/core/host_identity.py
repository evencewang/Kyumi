"""The host a CAD build ran on, for the build receipt and the worker's start record (drain-cad-worker-on-shutdown,
design Decision 5; plan §3 "CPU model recorded").

The receipt carries a compact CPU identity (`cpu_identity()`, under 200 bytes): the model, the x86-64 psABI level,
which of AVX-512F, AVX2 and FMA the CPU has, and a hash of its full flag list. The Fargate fleet mixes CPUs with and
without AVX-512, so a golden or build difference can be traced to its host. The full flag list, nproc, the cgroup
limits, numpy's SIMD features, zlib and the kernel go into `worker.started` only (`start_fields()`); they are
diagnostic and nothing sizes from them. Anything that cannot be read is None, never guessed. Read once per process.
"""

from __future__ import annotations

import hashlib
import os
import platform
import zlib
from functools import lru_cache
from pathlib import Path
from typing import Any

CPUINFO = Path("/proc/cpuinfo")
CGROUP = Path("/sys/fs/cgroup")
# The x86-64 psABI micro-architecture levels, as /proc/cpuinfo names their flags. Each level adds to the one below.
_LEVELS = (
    ("v2", frozenset({"cx16", "lahf_lm", "popcnt", "sse4_1", "sse4_2", "ssse3"})),
    ("v3", frozenset({"avx", "avx2", "bmi1", "bmi2", "f16c", "fma", "abm", "movbe", "xsave"})),
    ("v4", frozenset({"avx512f", "avx512bw", "avx512cd", "avx512dq", "avx512vl"})),
)
_RECEIPT_FLAGS = ("avx512f", "avx2", "fma")
_MODEL_CHARACTERS = 64
# The operational logger keeps string fields of at most this many characters (app/core/observability.py).
FIELD_CHARACTERS = 256


def parse_cpuinfo(text: str) -> tuple[str | None, list[str] | None]:
    """The first processor's model name and x86 flag list; None for what the text does not have (arm64 has no
    `flags` line)."""
    model: str | None = None
    flags: list[str] | None = None
    for line in text.splitlines():
        key, separator, value = line.partition(":")
        if not separator:
            continue
        key = key.strip()
        if key == "model name" and model is None:
            model = value.strip() or None
        elif key == "flags" and flags is None:
            flags = value.split()
        if model is not None and flags is not None:
            break
    return model, flags


def x86_level(flags: list[str] | None) -> str | None:
    """`v1`..`v4` from the flag list; None without one."""
    if flags is None:
        return None
    present = set(flags)
    level = "v1"
    for name, required in _LEVELS:
        if not required <= present:
            break
        level = name
    return level


def flags_hash(flags: list[str] | None) -> str | None:
    """The first 16 hex characters of the sha256 of the sorted, space-joined full flag list."""
    if not flags:
        return None
    return hashlib.sha256(" ".join(sorted(flags)).encode()).hexdigest()[:16]


def compact_cpu(model: str | None, flags: list[str] | None) -> dict[str, Any]:
    """The receipt's `cpu` object."""
    return {
        "model": model[:_MODEL_CHARACTERS] if model else None,
        "x86Level": x86_level(flags),
        "flags": [flag for flag in _RECEIPT_FLAGS if flag in flags] if flags is not None else None,
        "flagsHash": flags_hash(flags),
    }


def _read(path: Path) -> str | None:
    try:
        return path.read_text(encoding="utf-8", errors="replace").strip() or None
    except OSError:
        return None


@lru_cache(maxsize=1)
def _cpu() -> tuple[str | None, list[str] | None]:
    text = _read(CPUINFO)
    return parse_cpuinfo(text) if text else (None, None)


def cpu_identity() -> dict[str, Any]:
    """This host's compact CPU identity (cached)."""
    return compact_cpu(*_cpu())


def split_field(name: str, text: str | None, width: int = FIELD_CHARACTERS) -> dict[str, str]:
    """`text` as log fields of at most `width` characters, because the operational logger drops a longer string:
    `name`, then `name_2`, `name_3`, ...; concatenated in order they give `text` back."""
    if not text:
        return {}
    parts = [text[start:start + width] for start in range(0, len(text), width)]
    return {name if index == 0 else f"{name}_{index + 1}": part for index, part in enumerate(parts)}


def _nproc() -> int | None:
    try:
        return len(os.sched_getaffinity(0))  # type: ignore[attr-defined]
    except (AttributeError, OSError):
        return os.cpu_count()


def _numpy_simd() -> str | None:
    """numpy's runtime-enabled SIMD features, space-joined."""
    try:
        try:
            from numpy._core._multiarray_umath import __cpu_features__ as features  # type: ignore[attr-defined]
        except ImportError:
            from numpy.core._multiarray_umath import __cpu_features__ as features  # type: ignore[attr-defined,no-redef]
        return " ".join(sorted(name for name, enabled in features.items() if enabled)) or None
    except Exception:  # noqa: BLE001 - diagnostic only
        return None


@lru_cache(maxsize=1)
def start_fields() -> dict[str, Any]:
    """The worker's start record (cached): the full CPU identity and the limits it runs under."""
    model, flags = _cpu()
    return {
        "cpu_model": model[:FIELD_CHARACTERS] if model else None,
        "cpu_x86_level": x86_level(flags),
        "cpu_flags_hash": flags_hash(flags),
        **split_field("cpu_flags", " ".join(flags) if flags else None),
        "nproc": _nproc(),
        "cgroup_cpu_max": _read(CGROUP / "cpu.max"),
        "cgroup_memory_max": _read(CGROUP / "memory.max"),
        **split_field("numpy_simd", _numpy_simd()),
        "zlib_runtime": zlib.ZLIB_RUNTIME_VERSION,
        "kernel_release": platform.release() or None,
    }
