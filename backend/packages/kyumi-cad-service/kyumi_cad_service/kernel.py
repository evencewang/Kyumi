"""The exact geometry kernel: installed pythonocc-core and OCCT package versions and conda builds.

`OCC.VERSION` is pythonocc's own label and does not follow OCCT patch releases (pythonocc-core 7.9.3 on
OCCT 7.9.3 reports "7.9.0"), so it cannot key bundles or caches. The environment's package records
(`conda-meta`, which conda, mamba and micromamba all write) name the exact versions and builds installed, so a
patch bump or a same-version rebuild of either package changes every bundle id and cache key. Metadata only:
no OCC.Core import, so the HTTP server can read it at start-up. Nothing is guessed: the records must be those
of the prefix that holds the imported OCC package, and the pythonocc-core record must list that very file.
"""

import functools
import json
from pathlib import Path

PACKAGES = ("pythonocc-core", "occt")


class KernelIdentityError(RuntimeError):
    pass


def occ_init_file():
    import OCC  # the package __init__ only

    # absolute(), not resolve(): a soft-linked env must not be followed into the package cache.
    return Path(OCC.__file__).absolute()


def conda_meta_directory(occ_file=None):
    """The package records of the conda prefix that holds the imported OCC package; never another prefix."""
    occ_file = occ_init_file() if occ_file is None else Path(occ_file)
    for directory in occ_file.parents:
        if (directory / "conda-meta").is_dir():
            return directory / "conda-meta"
    raise KernelIdentityError("The geometry kernel's package records (conda-meta) were not found beside the imported OCC")


def read_records(conda_meta):
    """{package name: its one installed record} for PACKAGES, or an error."""
    found = {}
    for name in PACKAGES:
        records = []
        for path in Path(conda_meta).glob(f"{name}-*.json"):
            try:
                record = json.loads(path.read_text())
            except (OSError, ValueError) as error:
                raise KernelIdentityError(f"Unreadable package record {path.name}") from error
            if isinstance(record, dict) and record.get("name") == name:
                records.append(record)
        if len(records) != 1:
            raise KernelIdentityError(f"Expected one installed {name} package record, found {len(records)}")
        for field in ("version", "build"):
            if not isinstance(records[0].get(field), str) or not records[0][field]:
                raise KernelIdentityError(f"The installed {name} package record has no {field}")
        found[name] = records[0]
    return found


def check_owner(records, conda_meta, occ_file):
    """The pythonocc-core record must list the imported OCC/__init__.py, relative to its prefix."""
    try:
        relative = Path(occ_file).relative_to(Path(conda_meta).parent).as_posix()
    except ValueError as error:
        raise KernelIdentityError("The imported OCC is outside the prefix of these package records") from error
    files = records["pythonocc-core"].get("files")
    if not isinstance(files, list) or relative not in files:
        raise KernelIdentityError(f"The pythonocc-core package record does not list the imported {relative}")


def read_kernel(conda_meta, occ_file):
    """(versions, builds) for PACKAGES from the records in conda_meta, checked against the imported OCC file."""
    records = read_records(conda_meta)
    check_owner(records, conda_meta, occ_file)
    return ({name: records[name]["version"] for name in PACKAGES}, {name: records[name]["build"] for name in PACKAGES})


@functools.lru_cache(maxsize=None)
def _installed():
    occ_file = occ_init_file()
    versions, builds = read_kernel(conda_meta_directory(occ_file), occ_file)
    return tuple(versions.items()), tuple(builds.items())


def kernel_packages():
    """The running kernel's exact package versions, e.g. {"pythonocc-core": "7.9.3", "occt": "7.9.3"}."""
    return dict(_installed()[0])


def kernel_builds():
    """The running kernel's conda builds, e.g. {"pythonocc-core": "all_he6d032a_203", "occt": "all_h4856ae7_203"}."""
    return dict(_installed()[1])


def kernel_identity(packages=None, builds=None):
    """Canonical text for hashing into cache keys, e.g.
    "pythonocc-core=7.9.3=all_he6d032a_203;occt=7.9.3=all_h4856ae7_203"."""
    packages = kernel_packages() if packages is None else packages
    builds = kernel_builds() if builds is None else builds
    return ";".join(f"{name}={packages[name]}={builds[name]}" for name in PACKAGES)
