# Test fixtures

## box-mm.kcb

The display file (`KCD1`, `kyumi-cad-display` format 1) of the converter's own `box-mm.step` test fixture: one part,
6 faces, 12 edges, in mm. 5,048 bytes.

| | |
|---|---|
| Source | kyumi-restapi-main `packages/kyumi-cad-service/kyumi_cad_service/tests/fixtures/box-mm.step` at commit `997c8d5` (15,455 bytes) |
| Source sha256 | `a53487bddc4adb53ac175d0cb643db9d7aa3b1f2d0eca78565fcd2c26115fe6c` |
| Converter | `kyumi_cad_service` `0.1.0rc1` (output version `canonical-xcaf-2-0.1.0rc1`), the package at kyumi-restapi-main `997c8d5` (`git archive 997c8d5 packages/kyumi-cad-service`) |
| Kernel | pythonocc-core 7.9.3 / OCCT 7.9.3, macOS arm64 |
| Bundle id | `59d2f4faf4e79a0251bd9c79ae034f574c9317bfb9becd48333cae4139ba672c` |
| Output sha256 | `594363839421d54798b7491fb55eef9ce11b1ccd78674be24d1287de8ed7c030` (the same bytes on a second run with `--force`) |
| Made | 2026-10-02 |

The command, from the app's root, with `<pkg>` the exported `packages/kyumi-cad-service` folder:

```sh
node scripts/lab-fixtures.mjs --only box-mm --lab <pkg> --sources <pkg>/kyumi_cad_service/tests/fixtures \
  --python <an OCC 7.9.3 Python> --out <a scratch folder> --lab-commit 997c8d5
```

The display file has no machine paths in it. A converter change that changes its output (the golden gate in
kyumi-restapi-main says when) needs this file made again only if a harness test depends on the changed part of it.

## box-mm.view.kcb and box-mm.final.kcb

The two display files of one conversion of the same `box-mm.step` (attach-cad-index-after-view task 6.6).
`box-mm.view.kcb` is the converter's own view display (`convert(view_path=...)`, kyumi-restapi-main
`convert-cad-view-before-index`: the final drawing with every index field null), 3,760 bytes. `box-mm.final.kcb` is that
conversion's final display, 5,040 bytes. `converter-view.test.js` pins that the view and
`viewDisplay(<the final display's bytes>)` (`support/view-display.js`, which makes every other test's view) decode to
the same payload, and that the engine attaches the one to the other.

| | |
|---|---|
| Source | kyumi-restapi-main `packages/kyumi-cad-service/kyumi_cad_service/tests/fixtures/box-mm.step` (15,455 bytes), the file `box-mm.kcb` was made from |
| Source sha256 | `a53487bddc4adb53ac175d0cb643db9d7aa3b1f2d0eca78565fcd2c26115fe6c` |
| Converter | `kyumi_cad_service` `0.1.0rc1`, output version `canonical-xcaf-2-out2`: kyumi-restapi-main's working tree at `7aed20b` with `classify-cad-parts-once-per-definition` and `convert-cad-view-before-index` applied and not yet committed (import-speed plan rows 27 and 28; the run's snapshot `w7-28-done`). sha256 over the 25 `kyumi_cad_service/*.py` files in name order (each one's name, a NUL byte, its bytes): `a9e70455d76e72fe1e8e51e0ec6c70e7575d8a2766f7e2ee8630b54f08f3765e` |
| Kernel | pythonocc-core 7.9.3 / OCCT 7.9.3 (conda builds `novtk_h428f552_103` and `novtk_h1713e6e_103`), Python 3.12.8, macOS arm64 |
| Bundle id | `238f3d66de85ac9437ab58e37794cb6d5bb92fe10624daa9c03a69106d5a6d04` (both files; the conversion's result says `viewEqualsFinal: True`) |
| `box-mm.view.kcb` sha256 | `42b33fe876eaa46e3a653301ceca10bb4cd9ba767b6212d69b8faea884437240` |
| `box-mm.final.kcb` sha256 | `914a7f71c810c3b8634bb924deb2738f9d9185eee45eae3b319f701ad688b566` (both files are the same bytes on a second run) |
| Made | 2026-10-04 |

The command, in the converter package's folder (`packages/kyumi-cad-service`) with no `PYTHONPATH`; it is the call
`scripts/lab-fixtures.mjs` makes, and `<out>/box-mm.kcb` is kept here as `box-mm.final.kcb`:

```sh
<an OCC 7.9.3 Python> -B -c 'import sys
from kyumi_cad_service.convert import convert
view, sidecar, source, target = sys.argv[1:5]
convert(source, target, deviation_path=sidecar, view_path=view)' \
  <out>/box-mm.view.kcb <out>/box-mm.deviation.json kyumi_cad_service/tests/fixtures/box-mm.step <out>/box-mm.kcb
```

Neither file has a machine path in it.

**Why a second full display.** `box-mm.kcb` above is an earlier build of the same source file, so it is not this view's
final display, and today's converter and kernel build cannot make its bundle id again. Its payload differs from
`box-mm.final.kcb`'s in nine fields: the build's identity (`name`, `assemblyTree.name` and `shapes.name`: "box-mm" then,
"Model" now; `bundleId` and `generation`; `contract.converterVersion`: `canonical-xcaf-2-0.1.0rc1` then; the two
`contract.kernelBuilds`: `all_he6d032a_203` and `all_h4856ae7_203` then) and the last bit of some of `snapGeometry`'s
edge directions. The part's topology digest, the stats and the drawn arrays are the same. The harness's tests keep
`box-mm.kcb` (the rule above); the pair is read only by `converter-view.test.js`. When `box-mm.kcb` is made again by a
converter that writes a view, keep that conversion's view as `box-mm.view.kcb` and drop `box-mm.final.kcb`.

## window-contract.json

The shared window contract of the measured pick window (use-measured-pick-window task 1.2; kyumi-restapi-main
`deliver-cad-deviation-sidecar` design Decision 11): the deviation sidecar's file name, algorithm and reader limits, the
query's on-face windows for analytic and non-analytic faces without a measured value, and the measured window's floor
and factor. The engine's display tolerances are half these windows (`src/pin-model.js`), and its sidecar reader's limits
and algorithm are these (`src/deviation-sidecar.js`); `face-tolerance.test.js` and `deviation-load.test.js` pin both.

| | |
|---|---|
| Source | kyumi-restapi-main `tests/fixtures/cad-measured-pick-window/window-contract.json`, written from the converter package (row 18b's task 7.5), copied byte for byte |
| sha256 | `a4db377e27009578dbf2e002216327352403573b4195dfe32ff44d27da5ce9a3` (235 bytes) |
| Copied | 2026-10-02 |

A change to the contract is made in kyumi-restapi-main first; copy the file again byte for byte, and change the pinned
sha256 in `face-tolerance.test.js` and the engine's constants together.
