"""The query service's own settings, read with `os.getenv` (design Decision 2).

It never constructs `app.core.config.Settings`: the service holds only its signing secrets,
no Supabase key and no database address. The sizing defaults are D17's provisional values
from the local S3 stand-in (cad-port-plans/spikes/S3-query-service.md, "Provisional D17"):
provisional until the operator's Fargate S3 run re-derives them on Linux.
"""

from __future__ import annotations

import ipaddress
import os
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlsplit

MIN_SECRET_LENGTH = 32
FETCH_MODES = ("whole", "range")


class SettingsError(ValueError):
    """The service refuses to start with this configuration."""


@dataclass(frozen=True)
class QuerySettings:
    hmac_secret: str
    hmac_secret_previous: str
    # (scheme, host[:port]) sources must use. A bare host means https.
    storage_scheme: str
    storage_netloc: str
    workers: int = 2
    recycle_after: int = 500
    worker_max_rss_mb: int = 1200
    lru_mb: int = 600
    supervisor_cache_mb: int = 256
    queue_limit: int = 8
    disk_cache_mb: int = 10240
    cache_ttl_seconds: int = 86400
    fetch_mode: str = "whole"
    data_dir: Path = Path("/var/data/kyumi")
    test_ops: bool = False

    @property
    def cache_root(self) -> Path:
        return self.data_dir / "cad-query-cache"

    def __repr__(self) -> str:  # never print the secrets
        return (f"QuerySettings(storage={self.storage_scheme}://{self.storage_netloc}, "
                f"workers={self.workers}, recycle_after={self.recycle_after}, "
                f"worker_max_rss_mb={self.worker_max_rss_mb}, lru_mb={self.lru_mb}, "
                f"supervisor_cache_mb={self.supervisor_cache_mb}, queue_limit={self.queue_limit}, "
                f"disk_cache_mb={self.disk_cache_mb}, cache_ttl_seconds={self.cache_ttl_seconds}, "
                f"fetch_mode={self.fetch_mode})")

    __str__ = __repr__


def _int(env: Mapping[str, str], name: str, default: int, minimum: int = 1) -> int:
    raw = (env.get(name) or "").strip()
    if not raw:
        return default
    try:
        value = int(raw)
    except ValueError:
        raise SettingsError(f"{name} must be an integer.") from None
    if value < minimum:
        raise SettingsError(f"{name} must be at least {minimum}.")
    return value


def _is_loopback(host: str) -> bool:
    if host == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def parse_storage_origin(raw: str) -> tuple[str, str]:
    """A bare host (`abc.supabase.co`) means https. A full origin is accepted too; plain http
    only for a loopback host (a developer's local Supabase)."""
    value = raw.strip().rstrip("/")
    if not value:
        raise SettingsError("CAD_QUERY_STORAGE_ORIGIN is required.")
    if "://" not in value:
        value = "https://" + value
    parts = urlsplit(value)
    if parts.scheme not in ("https", "http") or not parts.hostname or parts.path or parts.query \
            or parts.fragment or parts.username or parts.password:
        raise SettingsError("CAD_QUERY_STORAGE_ORIGIN must be a host or an origin.")
    if parts.scheme == "http" and not _is_loopback(parts.hostname):
        raise SettingsError("CAD_QUERY_STORAGE_ORIGIN may use http only for a loopback host.")
    return parts.scheme, parts.netloc.lower()


def load_settings(env: Mapping[str, str] | None = None) -> QuerySettings:
    env = os.environ if env is None else env
    secret = env.get("CAD_QUERY_HMAC_SECRET") or ""
    if len(secret) < MIN_SECRET_LENGTH:
        raise SettingsError(
            f"CAD_QUERY_HMAC_SECRET must have at least {MIN_SECRET_LENGTH} characters.")
    previous = env.get("CAD_QUERY_HMAC_SECRET_PREVIOUS") or ""
    if previous and len(previous) < MIN_SECRET_LENGTH:
        raise SettingsError(
            f"CAD_QUERY_HMAC_SECRET_PREVIOUS must be empty or have at least {MIN_SECRET_LENGTH} characters.")
    scheme, netloc = parse_storage_origin(env.get("CAD_QUERY_STORAGE_ORIGIN") or "")
    fetch_mode = (env.get("CAD_QUERY_FETCH_MODE") or "whole").strip()
    if fetch_mode not in FETCH_MODES:
        raise SettingsError(f"CAD_QUERY_FETCH_MODE must be one of {', '.join(FETCH_MODES)}.")
    return QuerySettings(
        hmac_secret=secret,
        hmac_secret_previous=previous,
        storage_scheme=scheme,
        storage_netloc=netloc,
        workers=_int(env, "CAD_QUERY_WORKERS", 2),
        recycle_after=_int(env, "CAD_QUERY_RECYCLE_AFTER", 500),
        worker_max_rss_mb=_int(env, "CAD_QUERY_WORKER_MAX_RSS_MB", 1200, minimum=64),
        lru_mb=_int(env, "CAD_QUERY_LRU_MB", 600),
        supervisor_cache_mb=_int(env, "CAD_QUERY_SUPERVISOR_CACHE_MB", 256),
        queue_limit=_int(env, "CAD_QUERY_QUEUE_LIMIT", 8),
        disk_cache_mb=_int(env, "CAD_QUERY_DISK_CACHE_MB", 10240),
        cache_ttl_seconds=_int(env, "CAD_QUERY_CACHE_TTL_SECONDS", 86400),
        fetch_mode=fetch_mode,
        data_dir=Path((env.get("KYUMI_DATA_DIR") or "/var/data/kyumi").strip() or "/var/data/kyumi"),
        test_ops=(env.get("KYUMI_CAD_QUERY_TEST_OPS") or "").strip() == "1",
    )
