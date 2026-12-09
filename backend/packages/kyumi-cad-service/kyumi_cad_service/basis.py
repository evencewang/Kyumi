"""The converter's declared output identity (S1.2). No imports, so restapi reads it without loading the kernel.

The rule: change CONVERTER_OUTPUT_VERSION only together with a change of output (the display file with its bundleId,
generation and contract masked, plus every retained member), and only with a golden-corpus witness whose output changes
(packages/kyumi-cad-service/golden/expected/versions.json). Every later change of output is named
f"{CONVERTER}-out<N>": the frozen value below counts as output 1, the first change after it is "canonical-xcaf-2-out2",
and N grows by exactly one per change of output and never restarts. The package version (kyumi_cad_service.__version__)
is the distribution's and is never read for the output identity. restapi reads all four names.
"""

CONVERTER_OUTPUT_VERSION = "canonical-xcaf-2-out2"
# out2 (per-definition-work-units, re-key #1 with coarsen-display-angle folded in without its settings): each definition
# is tessellated once and its copies drawn as instances when every copy guard holds; the model name is the fixed "Model";
# exact data (manifest, retained BREPs, digests, snap data) is unchanged. Output 1 was "canonical-xcaf-2-0.1.0rc1".
# 2: adds snapGeometry and per-part topologyDigest (additive display fields).
# 3: the display is one binary file (display_format.py, card G4): Float32 drawing data, exact data Float64, repeated
#    parts sent once; entityMaps live only in the retained manifest.
SCHEMA = 3
CONVERTER = "canonical-xcaf-2"
# The mesher's angular deflection in radians: the contract's settings and the mesher read this one value.
ANGULAR_DEFLECTION = 0.12
