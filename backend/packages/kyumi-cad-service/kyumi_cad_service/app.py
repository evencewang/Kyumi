"""Loopback lab API. Native CAD work runs in bounded disposable processes.

The data folder is the host's: `serve(data_dir, port)` sets it (the lab checkout's `server/app.py` passes its own
`data/`); the package never derives one from its own location (L34).
"""

import gzip
import hashlib
import json
import os
import shutil
import subprocess
import sys
import threading
import tempfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from . import __version__, display_format
from .geometry import dev_source_hash
from .kernel import kernel_builds, kernel_identity, kernel_packages

PACKAGE = Path(__file__).resolve().parent
# The package's parent (the checkout, or site-packages): the workers run as `python -m kyumi_cad_service.<module>` from
# there, so the same package answers whether or not it is installed.
PARENT = PACKAGE.parent
DATA = None  # set by serve()
# One native operation at a time bounds both memory and worker count.
NATIVE = threading.BoundedSemaphore(1)
# A first Drone conversion takes 94 to 105 s on OCCT 7.9.3 under load (G3). The app allows 540 s.
CONVERT_TIMEOUT = int(os.environ.get("CAD_LAB_CONVERT_TIMEOUT", "300"))
# How long a request waits for the one native slot before "busy". Imports fail fast behind a running job;
# measure requests wait longer, because a cold measure takes 0.4 s and up to 1.6 s on a loaded machine (G3),
# and the face tool, the properties panel and Measure can call at the same time. Work stays one at a time.
IMPORT_WAIT = 1
MEASURE_WAIT = 10


def cache_version(kernel=None):
    """Display cache key: the package version (L38, CC19), the exact kernel packages and builds, not OCC.VERSION
    (7.9.3 reports "7.9.0"), so a kernel patch bump or rebuild reconverts every model once, and the display format.
    On a development machine (KYUMI_CAD_DEV_SOURCE_HASH=1) every package module's source as well: XCAF colour/name
    fixes must invalidate cached display payloads even when the converter entry point has not changed."""
    source = __version__.encode()
    if dev_source_hash():
        source += b"".join(
            path.name.encode() + b"\0" + path.read_bytes()
            for path in sorted(PACKAGE.glob("*.py"))
        )
    return hashlib.sha256(
        source
        + (kernel_identity() if kernel is None else kernel).encode()
        + f"\0{display_format.FORMAT}/{display_format.VERSION}".encode()
    ).hexdigest()[:20]


def accepts_gzip(header):
    """Whether an Accept-Encoding header allows gzip (an explicit gzip entry wins over *; q=0 refuses)."""
    allowed = {}
    for item in (header or "").split(","):
        name, *params = [part.strip() for part in item.split(";")]
        quality = 1.0
        for param in params:
            key, _, value = param.partition("=")
            if key.strip().lower() == "q":
                try:
                    quality = float(value)
                except ValueError:
                    quality = 0.0
        if name:
            allowed[name.lower()] = quality > 0
    return allowed.get("gzip", allowed.get("*", False))


def gzip_sibling(display):
    """The display file gzip-compressed once, beside it (level 6, no timestamp, mode 0644). Written atomically, so
    concurrent first requests at worst compress twice. Browsers decode it natively (Content-Encoding: gzip).
    convert.convert() removes it whenever it (re)writes the display, so it never outlives its source."""
    packed = display.with_name(display.name + ".gz")
    if not packed.exists():
        with tempfile.NamedTemporaryFile(dir=display.parent, prefix=".gzip-", delete=False) as handle:
            temporary = Path(handle.name)
            try:
                with open(display, "rb") as source, gzip.GzipFile(fileobj=handle, mode="wb", compresslevel=6, mtime=0) as sink:
                    shutil.copyfileobj(source, sink, 1 << 20)
                os.chmod(temporary, 0o644)  # as readable as the display itself (NamedTemporaryFile makes 0600)
            except BaseException:
                temporary.unlink(missing_ok=True)
                raise
        os.replace(temporary, packed)
    return packed


CACHE_VERSION = cache_version()


class Handler(BaseHTTPRequestHandler):
    def reply(self, code, payload):
        body = payload if isinstance(payload, bytes) else json.dumps(payload).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def worker(self, script, args, timeout, body=None, wait=IMPORT_WAIT):
        if not NATIVE.acquire(timeout=wait):
            raise ValueError("Geometry worker is busy; try again")
        try:
            result = subprocess.run(
                [sys.executable, "-m", f"kyumi_cad_service.{Path(script).stem}", *args],
                input=body,
                capture_output=True,
                text=True,
                timeout=timeout,
                cwd=PARENT,
            )
            if result.returncode:
                raise ValueError("Original geometry processing failed")
            return result.stdout
        finally:
            NATIVE.release()

    def send_display(self, display, body):
        """The binary display file with its own content type; `body` is the file itself or its gzip sibling."""
        self.send_response(200)
        self.send_header("Content-Type", display_format.CONTENT_TYPE)
        if body != display:
            self.send_header("Content-Encoding", "gzip")
        self.send_header("Vary", "Accept-Encoding")
        self.send_header("Content-Length", str(body.stat().st_size))
        self.end_headers()
        with open(body, "rb") as handle:
            shutil.copyfileobj(handle, self.wfile, 1 << 20)

    def convert(self, source, key):
        output = DATA / f"{CACHE_VERSION}-{key}{display_format.SUFFIX}"
        try:
            if not output.exists():
                output.with_name(output.name + ".gz").unlink(missing_ok=True)
                self.worker("convert.py", [str(source), str(output)], CONVERT_TIMEOUT)
            # gzip when the client accepts it (browsers always do); the compressed file is made once and kept.
            body = gzip_sibling(output) if accepts_gzip(self.headers.get("Accept-Encoding")) else output
        except subprocess.TimeoutExpired:
            return self.reply(422, {"error": f"STEP processing exceeded {CONVERT_TIMEOUT} seconds"})
        except Exception as error:
            return self.reply(422, {"error": str(error)})
        self.send_display(output, body)

    def do_GET(self):
        if self.path == "/api/demo":
            self.convert("demo", "demo-v1")
        elif self.path == "/api/health":
            self.reply(200, {"service": "cad-viewer-lab", "cacheVersion": CACHE_VERSION,
                             "displayFormat": {"format": display_format.FORMAT, "version": display_format.VERSION,
                                               "contentType": display_format.CONTENT_TYPE},
                             "kernelPackages": kernel_packages(), "kernelBuilds": kernel_builds(),
                             "capabilities": {"contractVersions": [1], "operations": [
                                 "references", "reference_frame", "aggregate_length",
                                 "aggregate_area", "inspect_v1", "angle_v1", "properties",
                                 "point_reference_v1", "section_profile_v1"]}})
        else:
            self.reply(404, {"error": "Not found"})

    def do_POST(self):
        if self.path not in ("/api/import", "/api/measure"):
            return self.reply(404, {"error": "Not found"})
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            return self.reply(400, {"error": "Invalid length"})
        limit = 16384 if self.path == "/api/measure" else 100 * 1024 * 1024
        if length <= 0 or length > limit:
            return self.reply(
                413, {"error": "Request is empty or exceeds the size limit"}
            )
        self.connection.settimeout(30)
        body = self.rfile.read(length)
        if len(body) != length:
            return self.reply(400, {"error": "Incomplete request"})
        if self.path == "/api/measure":
            try:
                request = json.loads(body)
                output = self.worker(
                    "measure.py", [str(DATA / "bundles")], 30, json.dumps(request), wait=MEASURE_WAIT
                )
                result = json.loads(output)
                self.reply(200 if result["ok"] else 422, result)
            except (ValueError, subprocess.TimeoutExpired) as error:
                self.reply(
                    422, {"ok": False, "code": "unavailable", "error": str(error)}
                )
            return
        key = hashlib.sha256(body).hexdigest()
        source = DATA / f"{key}.step"
        if not source.exists():
            with tempfile.NamedTemporaryFile(
                dir=DATA, prefix=".upload-", delete=False
            ) as upload:
                upload.write(body)
                temporary = Path(upload.name)
            os.replace(temporary, source)
        self.convert(source, key)


def serve(data_dir, port):
    """Serve on the loopback `port`, uploads, displays and retained bundles under `data_dir`."""
    global DATA
    DATA = Path(data_dir)
    DATA.mkdir(parents=True, exist_ok=True)
    print(f"CAD viewer lab API: http://127.0.0.1:{port}", flush=True)
    ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()


if __name__ == "__main__":
    serve(os.environ.get("CAD_LAB_DATA_DIR", Path.cwd() / "data"), int(os.environ.get("CAD_LAB_API_PORT", "8199")))
