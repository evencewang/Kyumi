"""Shared test helper (card G4): the display no longer carries entityMaps; the retained manifest does."""
import json
from pathlib import Path


def entity_maps(bundles, payload):
    """{partId: entityMap} from the retained manifest of `payload`'s bundle under `bundles`."""
    manifest = json.loads((Path(bundles) / payload["bundleId"] / "manifest.json").read_text())
    return {part_id: part["entityMap"] for part_id, part in manifest["parts"].items()}
