"""Validate immutable original references before exposing retained B-rep shapes."""

import hashlib
import json
import re
import time
from pathlib import Path

from .geometry import KINDS, entities, file_digest, read_shape, topology


class MeasurementError(ValueError):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def reject(message, code="unsupported"):
    raise MeasurementError(code, message)


# The kept manifest (read-cad-manifest-once): off unless a process turns it on. The query service's child does; the
# lab's tests, CLI and app, the converter and the golden suite read the file on every call, as before.
_KEEP = False
_KEPT = None  # [key, parsed manifest, SHA-256 of its bytes or None]
_PARSE_SECONDS = 0.0


def keep_manifests(enabled):
    """Keep the last parsed manifest in this process (on) or read the file on every call (off, the default; it also
    drops the kept one). Turn it on only where bundle files are never edited in place: in the query service a bundle
    directory is unpacked once, renamed into place and never written again, so the content at a bundle path never
    changes. Its file times are 0 (packs are written so), so the path, not the modification time, is what keys it."""
    global _KEEP, _KEPT
    _KEEP = bool(enabled)
    if not _KEEP:
        _KEPT = None


def manifest_parse_seconds():
    """The seconds this process has spent parsing manifests."""
    return _PARSE_SECONDS


def _key(path):
    stat = path.stat()
    return str(path.absolute()), stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns


def _manifest_at(path):
    """The parsed manifest at `path`. Kept (on), it is shared by every later call for the same file and must be
    treated as read-only. A call for another file drops the kept one before parsing, so two are never held."""
    global _KEPT, _PARSE_SECONDS
    if _KEEP:
        key = _key(path)
        if _KEPT is not None and _KEPT[0] == key:
            return _KEPT[1]
        _KEPT = None
    started = time.perf_counter()
    try:
        manifest = json.loads(path.read_text())
    finally:
        _PARSE_SECONDS += time.perf_counter() - started
    if _KEEP:
        _KEPT = [key, manifest, None]
    return manifest


def bundle_manifest(directory):
    """The parsed manifest of a bundle directory, `{}` when it cannot be read; through the kept manifest when on."""
    try:
        return _manifest_at(Path(directory) / "manifest.json")
    except (OSError, ValueError):
        return {}


def manifest_sha256(directory):
    """The SHA-256 of a bundle manifest's bytes. For the kept manifest's file it is computed once and kept with it;
    any other file is read and hashed on every call."""
    path = Path(directory) / "manifest.json"
    if _KEEP and _KEPT is not None and _KEPT[0] == _key(path):
        if _KEPT[2] is None:
            _KEPT[2] = hashlib.sha256(path.read_bytes()).hexdigest()
        return _KEPT[2]
    return hashlib.sha256(path.read_bytes()).hexdigest()


def read_bundle(root, request, *, versioned=False):
    bundle_id = request.get("bundleId")
    if not isinstance(bundle_id, str) or not re.fullmatch(r"[0-9a-f]{64}", bundle_id):
        reject("Invalid bundle identity", "invalid")
    if versioned:
        if type(request.get("contractVersion")) is not int or request["contractVersion"] != 1:
            reject("Unsupported contract version", "invalid")
        if "generation" not in request:
            reject("Missing geometry generation", "invalid")
    if request.get("generation", bundle_id) != bundle_id:
        reject("Geometry generation no longer matches", "stale")
    directory = Path(root) / bundle_id
    try:
        manifest = _manifest_at(directory / "manifest.json")
        if manifest["bundleId"] != bundle_id or not isinstance(manifest["parts"], dict):
            raise ValueError("bundle mismatch")
        if manifest.get("generation", bundle_id) != bundle_id:
            raise ValueError("generation mismatch")
        contract = manifest.get("contract")
        if versioned and contract is None:
            raise ValueError("source contract missing")
        if contract is not None:
            if not isinstance(contract, dict) or not isinstance(contract.get("sourceDigest"), str) or not re.fullmatch(r"[0-9a-f]{64}", contract["sourceDigest"]):
                raise ValueError("source digest invalid")
            digest = hashlib.sha256(json.dumps(contract, sort_keys=True).encode()).hexdigest()
            if digest != bundle_id:
                raise ValueError("source contract mismatch")
    except (OSError, ValueError, KeyError, TypeError):
        reject("Geometry bundle is unavailable or stale", "stale")
    return bundle_id, directory, manifest


def load_parts(directory, manifest, part_ids, shapes=None):
    """The retained shapes of `part_ids`, each verified against the manifest (bytes digest and topology).

    `shapes` (L36, the warm pool): a mapping keyed (bundleId, partId, sha256) the caller keeps between requests. A
    part found there is served as verified; a part missing is verified here once, then kept there. None (the lab's
    workers, one process per request) verifies every time, as before.
    """
    loaded = {}
    bundle_id = manifest.get("bundleId")
    for part_id in part_ids:
        part = manifest["parts"][part_id]
        key = None if shapes is None else (bundle_id, part_id, part.get("sha256"))
        if key is not None and key in shapes:
            loaded[part_id] = shapes[key]
            continue
        try:
            path = directory / part["file"]
            if path.parent != directory or file_digest(path) != part["sha256"]:
                raise ValueError("digest mismatch")
            shape = read_shape(path)
            if topology(shape) != part["topology"]:
                raise ValueError("topology mismatch")
        except (OSError, ValueError, KeyError, TypeError):
            reject("Retained geometry integrity check failed", "stale")
        if key is not None:
            shapes[key] = shape
        loaded[part_id] = shape
    return loaded


def resolve_parts(root, request, *, shapes=None):
    """Resolve a v1 model or unique occurrence-part scope before any cache hit."""
    bundle_id, directory, manifest = read_bundle(root, request, versioned=True)
    scope = request.get("scope")
    if not isinstance(scope, dict):
        reject("Invalid properties scope", "invalid")
    if scope == {"type": "model"}:
        part_ids = sorted(manifest["parts"])
        normalized = {"type": "model"}
    elif set(scope) == {"type", "partIds"} and scope["type"] == "parts":
        ids = scope["partIds"]
        if not isinstance(ids, list) or not 1 <= len(ids) <= 64 or not all(
            isinstance(part_id, str) and part_id for part_id in ids
        ):
            reject("Select 1 to 64 occurrence part IDs", "invalid")
        part_ids = sorted(set(ids))
        normalized = {"type": "parts", "partIds": part_ids}
    else:
        reject("Invalid properties scope", "invalid")
    if not part_ids:
        reject("Properties scope has no retained parts", "unavailable")
    if any(part_id not in manifest["parts"] for part_id in part_ids):
        reject("Properties scope contains an unknown part", "invalid")
    loaded = load_parts(directory, manifest, part_ids, shapes)
    return bundle_id, normalized, part_ids, loaded, manifest["contract"]


def resolve(root, request, *, minimum=1, maximum=2, versioned=False, shapes=None):
    bundle_id, directory, manifest = read_bundle(root, request, versioned=versioned)
    refs = request.get("entities")
    if not isinstance(refs, list) or not minimum <= len(refs) <= maximum:
        reject(f"Select {minimum} to {maximum} original entities", "invalid")
    plans = []
    for ref in refs:
        if not isinstance(ref, dict):
            reject("Invalid entity reference", "invalid")
        if versioned:
            if set(ref) != {"generation", "partId", "kind", "index"}:
                reject("Invalid original reference shape", "invalid")
            if ref["generation"] != bundle_id:
                reject("Original reference generation no longer matches", "stale")
        part_id, kind, index = ref.get("partId"), ref.get("kind"), ref.get("index")
        if not isinstance(part_id, str) or kind not in KINDS or type(index) is not int or index < 0:
            reject("Invalid entity reference", "invalid")
        part = manifest["parts"].get(part_id)
        if not isinstance(part, dict):
            reject("Invalid entity reference", "invalid")
        try:
            mapping = part["entityMap"][kind]
            if index >= len(mapping) or type(mapping[index]["canonicalIndex"]) is not int:
                raise IndexError
            canonical_index = mapping[index]["canonicalIndex"]
            if canonical_index < 0:
                raise IndexError
        except (KeyError, IndexError, TypeError):
            reject("Entity index is outside the retained map", "invalid")
        plans.append((part_id, part, kind, canonical_index))
    # Check every selected part's bytes and map before resolving any entity.
    loaded = load_parts(directory, manifest, list(dict.fromkeys(part_id for part_id, _, _, _ in plans)), shapes)
    resolved = []
    for part_id, _, kind, canonical_index in plans:
        items = entities(loaded[part_id], KINDS[kind])
        if canonical_index >= len(items):
            reject("Retained topology mapping failed validation", "stale")
        resolved.append((kind, items[canonical_index]))
    return bundle_id, resolved
