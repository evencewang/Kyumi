"""The conversion task's CPU budget (run-cad-conversion-service, design Decision 2; plan §3 "Pool sizing").

`CAD_BUNDLE_CPU_BUDGET` is explicit because a container's view of its CPUs is unreliable: a container's `cpu` maps to
CPU shares, not a quota, and on EC2 a container reads the host's CPU count. The runner resolves it once, at start:
- a positive integer, at least `CAD_BUNDLE_CONCURRENCY_LIMIT`; anything else refuses the start (exit 2);
- unset (local lane runs): the concurrency limit, with a warning; never `os.cpu_count()`.
The cgroup quota (v2 `cpu.max`, or the v1 CFS quota and period), the affinity mask and `os.cpu_count()` are read
only to be logged beside it, with a warning when the budget exceeds a finite quota or the mask. The checker pins the
budget to the task's vCPU count. Each build passes its share (`build_share`) to the converter, whose definition pool
sizes from it (supervise-cad-build-process-tree, design Decision 18). Standard library only: the runner's top level
stays import-light.
"""

from __future__ import annotations

import os
import re
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

CGROUP = Path("/sys/fs/cgroup")
VARIABLE = "CAD_BUNDLE_CPU_BUDGET"
_POSITIVE_INTEGER = re.compile(r"[0-9]+")


@dataclass(frozen=True)
class CpuBudget:
    """The budget and what the host says beside it. `quota_cpus` is None when there is no finite quota (or it
    cannot be read); `affinity` and `cpu_count` are None when unknown."""

    budget: int
    configured: bool
    quota_cpus: float | None
    cpu_max: str | None
    affinity: int | None
    cpu_count: int | None
    warnings: tuple[str, ...] = ()
    # Each build's share, the budget ÷ the concurrency limit (supervise-cad-build-process-tree, design Decision 18).
    share: int = 1

    def log_fields(self) -> dict[str, Any]:
        """The fields of `cad_conversion.ready`."""
        return {"cpu_budget": self.budget, "cpu_budget_configured": self.configured,
                "cpu_budget_share": self.share,
                "cgroup_cpu_quota": self.quota_cpus, "cgroup_cpu_max": self.cpu_max,
                "affinity_cpus": self.affinity, "os_cpu_count": self.cpu_count}


def parse_cpu_max(text: str | None) -> float | None:
    """CPUs from a cgroup v2 `cpu.max` (`<quota> <period>`, `max` for none): `200000 100000` is 2.0."""
    parts = (text or "").split()
    if len(parts) != 2 or parts[0] == "max":
        return None
    try:
        quota, period = int(parts[0]), int(parts[1])
    except ValueError:
        return None
    return quota / period if quota > 0 and period > 0 else None


def read_quota(root: Path = CGROUP) -> tuple[float | None, str | None]:
    """The finite CPU quota in CPUs and its raw text: cgroup v2 `cpu.max`, else the v1 CFS quota and period
    (a quota of -1 is none)."""
    cpu_max = _read(root / "cpu.max")
    if cpu_max is not None:
        return parse_cpu_max(cpu_max), cpu_max
    for directory in ("cpu", "cpu,cpuacct"):
        quota, period = _read(root / directory / "cpu.cfs_quota_us"), _read(root / directory / "cpu.cfs_period_us")
        if quota is not None and period is not None:
            return parse_cpu_max(f"{quota} {period}"), f"{quota} {period}"  # -1 parses as no quota
    return None, None


def affinity_count() -> int | None:
    """How many CPUs this process may run on; None where the platform cannot tell (macOS)."""
    try:
        return len(os.sched_getaffinity(0))  # type: ignore[attr-defined]
    except (AttributeError, OSError):
        return None


def resolve(value: str | None, concurrency: int, *, cgroup_root: Path = CGROUP,
            affinity: Callable[[], int | None] = affinity_count,
            cpu_count: Callable[[], int | None] = os.cpu_count) -> CpuBudget:
    """The budget from `CAD_BUNDLE_CPU_BUDGET` (`value`, stripped; None when unset). ValueError, naming the values,
    when it is not a positive integer or `concurrency` exceeds it."""
    warnings: list[str] = []
    if value is None:
        budget, configured = concurrency, False
        warnings.append(f"{VARIABLE} is unset: the budget is the concurrency limit ({concurrency}).")
    elif _POSITIVE_INTEGER.fullmatch(value) and int(value) > 0:
        budget, configured = int(value), True
    else:
        raise ValueError(f"{VARIABLE} must be a positive integer, not {value!r}.")
    if concurrency > budget:
        raise ValueError(f"CAD_BUNDLE_CONCURRENCY_LIMIT ({concurrency}) exceeds {VARIABLE} ({budget}): "
                           "a conversion task runs at most one build per CPU of its budget.")
    quota, cpu_max = read_quota(cgroup_root)
    mask, count = affinity(), cpu_count()
    if quota is not None and budget > quota:
        warnings.append(f"{VARIABLE} ({budget}) exceeds the cgroup CPU quota ({quota:g}).")
    if mask is not None and budget > mask:
        warnings.append(f"{VARIABLE} ({budget}) exceeds the CPU affinity mask ({mask}).")
    return CpuBudget(budget=budget, configured=configured, quota_cpus=quota, cpu_max=cpu_max, affinity=mask,
                     cpu_count=count, warnings=tuple(warnings), share=budget // concurrency)


def build_share(value: str | None, concurrency: int) -> int:
    """Each build's share of the budget, `CAD_BUNDLE_CPU_BUDGET ÷ CAD_BUNDLE_CONCURRENCY_LIMIT` (integer division), which
    the build passes to the converter as `cpu_budget` (supervise-cad-build-process-tree, design Decision 18); the
    converter clamps it to the cgroup quota or the affinity mask and sizes its pool from it. 1 (serial conversion)
    when the budget is unset (it is then the concurrency limit) or not a positive integer: the API process never
    checks it, and the conversion runner refuses to start on a bad value, so this never hides one there."""
    if value is None or not _POSITIVE_INTEGER.fullmatch(value) or concurrency < 1:
        return 1
    return max(1, int(value) // concurrency)


def _read(path: Path) -> str | None:
    try:
        return path.read_text(encoding="utf-8", errors="replace").strip() or None
    except OSError:
        return None
