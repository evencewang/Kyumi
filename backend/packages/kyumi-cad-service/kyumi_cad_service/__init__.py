"""kyumi_cad_service: the CAD viewer lab's Python, as a package (design.md D10 L34).

STEP conversion to the lab's binary display and retained B-rep bundles, and the measuring operations over them.
Native work imports OCC (pythonocc-core 7.9.3, installed by conda, never by pip).

`__version__` is the distribution's version. It stays 0.1.0rc1 while restapi's bundle identity still embeds it
(app/services/cad_bundle/identity.py, until restapi decouple-cad-bundle-identity is deployed): changing it before then
re-keys every bundle. The converter's output identity is `basis.CONVERTER_OUTPUT_VERSION`, independent of this version
(D60 decision 2 replaces 27.9A for identity).
"""

__version__ = "0.1.0rc1"  # pre-release cut for 3.3a (CC28); 2.19 sets the release version
