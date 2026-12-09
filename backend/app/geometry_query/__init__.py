"""Internal geometry query service (docs/cad-geometry-query.md).

A separate ASGI app (`app.geometry_query.server:app`) that answers signed measurement queries
from the original B-rep of a CAD bundle, with warm spawned children. Evence Wang's service plumbing
(cad-port/implementation), imported in cad-lab-port-v2 card 3.2b; the children run the lab's
measuring code (`kyumi_cad_service`) from card 6.1. The supervisor side of this package never imports
OCC or `app.core.config`; only `child` touches the kernel.
"""
