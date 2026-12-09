"""CloudWatch embedded-metric-format (EMF) lines (drain-cad-worker-on-shutdown, design Decision 6).

Production logs are `message key=value` text, which no metric filter can read a number from, so numbers are
published as bare EMF JSON objects, one per line, through the `kyumi.metrics` logger: `app/log_config.json` gives it
its own stdout handler with a `%(message)s` format and no propagation, so no prefix is added and CloudWatch Logs
turns each line into metrics. Namespace `Kyumi/CadBundles`, dimension `Service` (`api` or `conversion`, set by
each entry point); a line may add dimension sets (`extra_dimension_sets`). Properties carry correlation ids and
dimension values only, never a path, file name, URL or user id. Emitting never raises and never changes what the
caller does.
"""

from __future__ import annotations

import json
import logging
import math
import time
from collections.abc import Mapping, Sequence

NAMESPACE = "Kyumi/CadBundles"
_logger = logging.getLogger("kyumi.metrics")
_service = "unknown"


def set_service(name: str) -> None:
    """The `Service` dimension of every later line: `api` or `conversion`."""
    global _service
    _service = name


def emit(metrics: Mapping[str, tuple[float | int | None, str]], *,
         properties: Mapping[str, str | int | float | None] | None = None,
         extra_dimension_sets: Sequence[Sequence[str]] = ()) -> None:
    """One EMF line for `metrics` ({name: (value, unit)}; a None value is left out, and nothing is written
    when no value is left). `extra_dimension_sets` publishes the same values under more dimension sets, after
    `["Service"]`; each dimension they name beyond `Service` is a property of the line
    (guard-cad-bundle-rekey-rollouts: `["Service", "JobKind"]`)."""
    try:
        values = {name: value for name, (value, _unit) in metrics.items()
                  if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)}
        if not values:
            return
        record = {
            "_aws": {
                "Timestamp": int(time.time() * 1000),
                "CloudWatchMetrics": [{
                    "Namespace": NAMESPACE,
                    "Dimensions": [["Service"], *(list(names) for names in extra_dimension_sets)],
                    "Metrics": [{"Name": name, "Unit": metrics[name][1]} for name in values],
                }],
            },
            "Service": _service,
            **{key: value for key, value in (properties or {}).items() if value is not None},
            **values,
        }
        _logger.info(json.dumps(record, separators=(",", ":"), allow_nan=False))
    except Exception:  # noqa: BLE001 - a metric is never worth an outcome
        pass
