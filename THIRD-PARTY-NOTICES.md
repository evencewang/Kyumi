# Third-party notices

The Kyumi Source-Available License applies to Kyumi's first-party materials. Third-party code and assets retain their own terms.

- The source tree includes the MIT-licensed viewport gizmo. [Viewport gizmo license](https://github.com/evencewang/Kyumi/blob/v1.2.0/packages/three-viewport-gizmo/LICENSE)
- The CAD viewer identifies source and symbols reused from third parties. [CAD engine notices](https://github.com/evencewang/Kyumi/blob/v1.2.0/packages/cad-engine/THIRD-PARTY-NOTICES.txt)
- The backend builds against Open CASCADE Technology 7.9.3 under LGPL-2.1 with its exception and pythonocc-core 7.9.3 under LGPL-3.0. [OCCT license](https://github.com/Open-Cascade-SAS/OCCT/blob/V7_9_3/LICENSE_LGPL_21.txt) · [OCCT exception](https://github.com/Open-Cascade-SAS/OCCT/blob/V7_9_3/OCCT_LGPL_EXCEPTION.txt) · [pythonocc-core license](https://github.com/tpaviot/pythonocc-core/blob/7.9.3/LICENSE)
- PDF work uses WeasyPrint under BSD-3-Clause, Pillow under its MIT-CMU terms, and pypdfium2 under BSD-3-Clause and Apache-2.0. The pypdfium2 wheels include PDFium and its dependency notices. [WeasyPrint](https://pypi.org/project/weasyprint/70.0/) · [Pillow](https://github.com/python-pillow/Pillow/blob/main/LICENSE) · [pypdfium2](https://pypi.org/project/pypdfium2/5.15.2/)

## Linux AMD64 images

The [v1.2.0 release](https://github.com/evencewang/Kyumi/releases/tag/v1.2.0) provides the corresponding third-party sources, recipes, and notices alongside the prebuilt images. The separate source archives cover the CAD environment, operating system packages, web server, and other runtime dependencies. Each component retains its upstream license, including the rights to modify or replace covered libraries and debug those modifications.

The web image serves frontend licenses at `/licenses/frontend.md`, `/licenses/three-viewport-gizmo.txt`, and `/licenses/cad-engine.txt`. The bundle also includes `viewport-LICENSE` and `cad-engine-notices.txt`. The API and migration images include system package copyright files under `/usr/share/doc`.

The [API Dockerfile](https://github.com/evencewang/Kyumi/blob/v1.2.0/backend/Dockerfile) and [web and migration Dockerfile](https://github.com/evencewang/Kyumi/blob/v1.2.0/self-host/Dockerfile) show how the images are assembled. To run with replacement libraries, use a compatible build of the library in the corresponding image and follow the [source installation instructions](https://github.com/evencewang/Kyumi/blob/v1.2.0/self-host/README.md#run-from-source).

The source install obtains dependencies from their upstream registries. [Frontend lockfile](https://github.com/evencewang/Kyumi/blob/v1.2.0/package-lock.json) · [Backend dependencies](https://github.com/evencewang/Kyumi/blob/v1.2.0/backend/pyproject.toml) · [Linux CAD environment](https://github.com/evencewang/Kyumi/blob/v1.2.0/backend/deploy/conda-linux-64.lock)
