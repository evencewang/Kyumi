"""The conversion worker as its own process: `python -m app.workers.cad_conversion`.

cad-lab-port-v2 card 3.4 (design D5 "Worker values", R3-1A, 29.5B, EK2A, CC20); run-cad-conversion-service. Runs the
API image with a different command and starts `DurableCadBundleWorker` only: no HTTP, no processing or report worker,
no event dispatcher. In production it is the ECS service `kyumi-cad-conversion-prod`: one or more conversion tasks,
each at concurrency 1; claims are lease-fenced, so several claimants are safe. The lane runner is the same entry with
`CAD_BUNDLE_CONCURRENCY_LIMIT=1`. The API task claims too until the cut-over sets `CAD_BUNDLE_WORKER_IN_API=false`
there. This process requires `CAD_BUNDLE_ENABLED=true`, plus `ASSEMBLY_WORKER_DATABASE_URL`, `SUPABASE_URL` and
`SUPABASE_SERVICE_ROLE_KEY`, and refuses a concurrency above `CAD_BUNDLE_CPU_BUDGET` (exit 2). It keeps one warm build
child per slot (supervise-cad-build-process-tree), and installs the service hooks (scale-in protection when `ECS_AGENT_URI` is set, the liveness file, the busy meter). SIGTERM or SIGINT
drains the worker (its in-flight conversion gets `ASSEMBLY_WORKER_DRAIN_SECONDS`, then is interrupted and requeued
at once; drain-cad-worker-on-shutdown), then native stragglers are killed and the database closed. Its EMF metric
lines carry `Service=conversion`.

Import-light (run-cad-conversion-service, design Decision 3): every spawned build child re-runs this module's top
level, so it imports only the standard library, the metrics writer, the operational logger and the OCC child
helper; the web framework, the database driver and the Supabase client load inside `run()`, in the parent only.
"""

from __future__ import annotations

import asyncio
import json
import logging
import logging.config
import signal
import sys
from pathlib import Path

from app.core.metrics import set_service as set_metric_service
from app.core.observability import OperationalLogger
from app.services.occ_subprocess import kill_active_children, start_warm_children

logger = OperationalLogger(__name__)
LOG_CONFIG = Path(__file__).resolve().parents[1] / "log_config.json"
# supervise-cad-build-process-tree (design Decision 19): one warm build child per slot, with these imported, so a build
# skips the child's spawn and the converter's import (about 0.42 s measured on arm64).
WARM_PRELOAD = ("kyumi_cad_service.convert", "app.services.cad_bundle.lab_converter")


class Refused(RuntimeError):
    """This process will not start; the message is this module's own text (no secret), so it is logged."""


def configure_logging() -> None:
    """The API's log format (app/log_config.json) for this process too; the root logger at INFO."""
    try:
        logging.config.dictConfig(json.loads(LOG_CONFIG.read_text()))
    except Exception:  # noqa: BLE001 - a broken config file must not stop the worker
        logging.basicConfig(stream=sys.stderr, level=logging.INFO)
    logging.getLogger().setLevel(logging.INFO)
    if not logging.getLogger().handlers:
        logging.basicConfig(stream=sys.stderr, level=logging.INFO)


async def run(stop: asyncio.Event) -> None:
    """Start the worker, wait for `stop`, drain."""
    from functools import partial

    from app.api.dependencies import get_app_settings, get_durable_cad_bundle_worker
    from app.core.cad_bundle_database import close_cad_bundle_database, init_cad_bundle_database
    from app.core.ecs_metadata import metadata_uri
    from app.core.product_analytics import shutdown_product_analytics
    from app.services.cad_bundle import cpu_budget, task_protection
    from app.services.cad_bundle.service_hooks import ConversionTaskHooks, publish_busy_fraction

    set_metric_service("conversion")
    settings = get_app_settings()
    if not settings.cad_bundle_enabled:
        raise Refused("CAD_BUNDLE_ENABLED must be true for the conversion worker.")
    try:
        budget = cpu_budget.resolve(settings.cad_bundle_cpu_budget, settings.cad_bundle_concurrency_limit)
    except ValueError as error:
        raise Refused(str(error)) from None
    ready = await init_cad_bundle_database(settings)
    if not ready:
        raise Refused("ASSEMBLY_WORKER_DATABASE_URL is required for the conversion worker.")
    agent = task_protection.agent_uri()
    hooks = ConversionTaskHooks(
        timeout_seconds=settings.cad_bundle_timeout_seconds,
        protect=partial(task_protection.update_protection, agent) if agent is not None else None)
    worker = get_durable_cad_bundle_worker()
    worker.install_hooks(hooks)
    start_warm_children("cad_bundle", settings.cad_bundle_concurrency_limit, WARM_PRELOAD)  # killed at the stop below
    worker.start()
    meter = asyncio.create_task(publish_busy_fraction(hooks)) if metadata_uri() is not None else None
    logger.info("Conversion worker process is ready.", event="cad_conversion.ready",
                concurrency_limit=settings.cad_bundle_concurrency_limit,
                timeout_seconds=settings.cad_bundle_timeout_seconds,
                max_rss_mb=settings.cad_bundle_max_rss_mb, max_attempts=settings.cad_bundle_max_attempts,
                task_protection=agent is not None, **budget.log_fields())
    for warning in budget.warnings:
        logger.warning(warning, event="cad_conversion.cpu_budget_warning", **budget.log_fields())
    try:
        await stop.wait()
        logger.info("Conversion worker process draining.", event="cad_conversion.draining")
    finally:
        try:
            if meter is not None:
                meter.cancel()
                await asyncio.gather(meter, return_exceptions=True)
            await worker.stop()
        finally:
            kill_active_children()
            try:
                await close_cad_bundle_database()
            finally:
                # The worker's `cad_import_finished` events, flushed last as the API's lifespan does
                # (refine-product-analytics D13), even when the database close fails; a no-op when
                # nothing was sent.
                await shutdown_product_analytics()
        logger.info("Conversion worker process stopped.", event="cad_conversion.stopped")


def main() -> int:
    configure_logging()
    loop = asyncio.new_event_loop()
    asyncio.set_event_loop(loop)
    stop = asyncio.Event()
    for signum in (signal.SIGTERM, signal.SIGINT):
        loop.add_signal_handler(signum, stop.set)
    try:
        loop.run_until_complete(run(stop))
    except RuntimeError as error:
        logger.error("Conversion worker process refused to start.", event="cad_conversion.refused",
                     reason=str(error)[:256] if isinstance(error, Refused) else None, error=error)
        return 2
    finally:
        loop.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
