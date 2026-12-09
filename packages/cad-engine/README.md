# @kyumi-ai/cad-engine

The CAD viewer engine the app ships: the 3D viewer the lab viewer host (`src/components/workspace/lab-viewer/`)
mounts with `createViewer`. First-party source in this repository since `adopt-cad-engine-source` (plan row 0a,
decision 31): the app's Vite compiles it with the app in development, tests and the production build. There is no
build step of its own and no generated file; the package is `private` and never published.

## Provenance

Taken over on 2026-10-02 from the shipped `vendor/kyumi-ai-cad-engine-0.1.0-rc.1.tgz` (sha256
`3a3224ab60f540fc1c33031edeb7b86102e82527f8204e91ed9394b885a6b514`), which kyumi-CAD-lab cut and the app vendored:

- `src/`: the 122 JavaScript modules, byte for byte the `sourcesContent` of the tarball's `dist-lib/index.js.map`
  (`../src/<name>.js`), and `src/viewer.html`, decoded from the map's `../src/viewer.html?raw` module (encoding it
  again as `"export default " + JSON.stringify(html)` gives that module byte for byte). Line numbers are the shipped
  source's, so citations of `src/<file>:<line>` hold.
- `src/index.js` is the one new module: it re-exports the eight values the shipped `dist-lib/index.js` exported, and
  the values later changes add (below).
  Modules added by later changes: `src/deviation-sidecar.js` (use-measured-pick-window, the load's deviation sidecar);
  `src/indexing-reasons.js`, `src/indexing-gates.js` and `src/index-attach.js` (attach-cad-index-after-view: the wording
  for what waits while a model's index is still being made, which actions, menu items and row panels wait, and the
  check and field copy that attach the index to the model on screen); `src/pointer-report.js`, `src/part-frames.js`
  and `src/remote-pointers.js` (add-live-presence: the `pointer` event, a part's own frame under explode, and the
  others' pointers drawn over the model by `commands.remotePointers.set`).
- `index.d.ts`, `cad-engine.css`, `restyle-a.css` and `THIRD-PARTY-NOTICES.txt` are the tarball's `dist-lib/` files,
  byte-identical.
- The name and version stay `@kyumi-ai/cad-engine` `0.1.0-rc.1`. Later engine changes do not bump it: nothing reads it,
  and the bundle identity reads the converter's version, never the engine's.

## Rules

- **The source was taken over verbatim.** Edit it as first-party code, with tests (below). It keeps the lab's style:
  ESLint ignores `packages/cad-engine`, and it is plain JavaScript (TypeScript reads only `index.d.ts`).
- **The types are hand-maintained.** `index.d.ts` is the public contract (`createViewer`, `ViewerServices`,
  `LoadRequest`, ...). A change to the surface updates it in the same change. `test/public-surface.test.js` checks the
  entry against the declarations: the entry exports the shipped eight values and the later ones (today two,
  `indexingReason` and `INDEXING_TOOLS`); `index.d.ts` declares exactly the eight and re-exports the later ones in one
  line from their own declaration file; that file declares exactly them.
- **The package's paths** (`package.json` `exports`). `@kyumi-ai/cad-engine` is the entry (`src/index.js`, typed by
  `index.d.ts`): importing anything from it loads the viewer. `@kyumi-ai/cad-engine/indexing-reasons`
  (`src/indexing-reasons.js`, typed by `indexing-reasons.d.ts`) is the indexing wording alone: the module has no imports,
  so an app screen with no viewer reads the words there without loading the engine, and the entry re-exports the same
  two values. So TypeScript reads two declaration files, `index.d.ts` and `indexing-reasons.d.ts`, not `index.d.ts`
  alone. `@kyumi-ai/cad-engine/vite` is the Vite plugin; the three stylesheets are `cad-engine.css`,
  `cad-engine-additions.css` and `restyle-a.css`. `src/indexing-gates.js` (the engine's action, menu and panel ids that
  wait for the index) is internal: no path leads to it.
- **`cad-engine.css` is never edited.** It is the compiled, `.kcv`-scoped stylesheet of the engine's 14 source sheets,
  which the source map does not carry. The engine source's own stylesheet imports (`src/main.js:2-20`) resolve to an
  empty module (the Vite plugin), so the compiled file is the engine's only compiled stylesheet. A new or changed engine
  rule goes in `cad-engine-additions.css`, written by hand under the `.kcv` scope (attach-cad-index-after-view created it,
  for the dimmed look of the tools that wait for the index). It is in `exports`, `LabViewerHost.tsx` imports it right
  after `cad-engine.css` and before `restyle-a.css`, and `test/components/workspace/lab-viewer-restyle.test.ts` pins that
  order; a later rule is added to the same file (show-cad-indexing-progress added the status strip slot's three).
  The app's Tailwind does not scan this package (`@source not` in `src/index.css`).
- **The host's slots** (`viewer.slots`, typed in `index.d.ts`) are the three places where the app draws inside the
  viewer. `sideCardBody` is the side card's body (the app's issue content) and `toastLane` the app's toasts under the
  viewer's line, which wait undrawn while a dropdown under the tool row is open. `statusStrip` (show-cad-indexing-progress;
  contracts Part C, C6) is `#status-strip-slot`, an empty box that is the first child of `#bottom-slot` in
  `src/viewer.html`: at the bottom centre, directly above the navigation pill. The app portals its indexing strip into it
  while a model's index of faces and edges is being made. It is listed in `bottomChrome()` (`src/main.js`), so every
  dropdown under the tool row stops 16 px above the strip and never hides it; the pill's own Select menu still opens over
  it. Empty, the slot has no box (`cad-engine-additions.css`), so it takes no room: keep it without white space in
  `viewer.html`, and a host leaves nothing in it when it shows nothing.
- **`three-cad-viewer` is pinned at `5.0.7`, with three.js taken out.** The published `dist/three-cad-viewer.esm.js`
  inlines three.js r184. `three-cad-viewer-externals.json` records how the build takes it out and imports the app's
  single copy instead, as the shipped bundle did: the input file's sha256, the dropped line ranges, the imports and the
  shipped revision guard, and the output's sha256. `vite-plugin.js` (`@kyumi-ai/cad-engine/vite`, used by
  `vite.config.ts` and `vitest.config.ts`) applies it in `load`, checked by hash both ways, and stops a build that
  bundled the library without it.
- **Bumping `three-cad-viewer`:** change the pin in `package.json`, install, run
  `node packages/cad-engine/scripts/derive-three-cad-viewer-externals.mjs`, review the new spec (its ranges and
  imports), run `test/three-cad-viewer-externals.test.js`, and check the viewer in a browser (`/lab-test`). Until the
  spec is derived again, every build and the development server stop with "re-derive". A `three` bump is its own change,
  moving the peer range here, `three-cad-viewer`, `@types/three` and `@kyumi-ai/three-viewport-gizmo` together.

## Tests

`test/` runs with the app's unit tests (`npm run test:app`; Vitest's `include` has `packages/cad-engine/test/**/*.test.js`),
in jsdom:

- `support/three-cad-viewer-stand-in.js` stands in for the WebGL library (`vi.mock('three-cad-viewer', ...)`): it
  builds the scene the engine reads with real three.js objects, records every call, and holds a camera tests can move,
  an id picker that finds nothing and one cut-surface unit per part. An engine change that calls another library member
  adds it there. Its edge geometry has no Line2 members, so a drawn stroke or highlight line is not built in jsdom.
- `support/services.js` makes every host service a spy; `support/mount.js` mounts the viewer as the app does.
- `fixtures/box-mm.kcb` is a converter display file; `fixtures/box-mm.view.kcb` and `fixtures/box-mm.final.kcb` are a
  later conversion's own view display and final display; `fixtures/window-contract.json` is kyumi-restapi-main's shared
  window contract, copied byte for byte (`fixtures/PROVENANCE.md`). `support/pick-window.js` builds the pick-window
  cases (the box with faces retyped as B-spline faces, small shapes, old pins, a sidecar).
- `mount.test.js`, `load-path.test.js` (the load path as shipped), `public-surface.test.js`, `vite-plugin.test.js`,
  `three-cad-viewer-externals.test.js`, and use-measured-pick-window's `pick-window-today.test.js` (the tolerances as
  shipped), `face-tolerance.test.js` and `deviation-load.test.js`.
- attach-cad-index-after-view (a model shown before its index is made, then the index attached):
  `full-load-today.test.js` (a full load as shipped: its events, its host calls, every control a view dims),
  `indexing-reasons.test.js` (the wording, its two paths and the gate maps), `annotation-sync.test.js` (the kept
  measurements' and the callouts' syncs closed for a view), `view-load.test.js` (the view display helper and a view
  load), `indexing-gates.test.js` (the dimmed tools: button, key, menu item, the additions stylesheet) and
  `index-attach.test.js` (the index decode, the identity check and the copy, the attach, a failed indexing).
  `converter-view.test.js` holds the converter's own view display against the helper's: one conversion's view and final
  display decode to the same payload through `viewDisplay`, and the viewer attaches the one to the other.
  `support/view-display.js` makes a view display from a full display's bytes (`viewDisplay`) and edits a display's
  header (`editDisplayHeader`); it has no imports, so a fixture script outside the harness can use it too. `support/indexing.js` holds
  what those tests share (a host's pin, callout and kept record, the keys and menus, a two-part display).
- show-cad-indexing-progress: `status-strip-slot.test.js` (the host's slot above the pill: where it is, that an empty
  slot matches the no-box rule and counts for nothing, and that an open dropdown is capped 16 px above a filled one).
- speed-up-cad-viewer-frames: `camera-move-savings.test.js` (the per-frame savings while the camera moves, on real
  three.js objects shaped as three-cad-viewer builds them: the model walk skipped in renders while moving and current,
  walked in full after a build, an addition or a cut change; hidden stencils skipped only with no cut; highlight points
  drawn only while lit; the pins' relayout filter; the drag hover; and the library anchors this reads), and
  `camera-move-savings-mounted.test.js` (the same savings in the mounted engine: installed on each model load, and a wheel
  step's render skipping the walk).
- add-live-presence (3D pointers): `pointer-report.test.js` (the report and its pacing: one a frame, quiet while a
  button is held or the camera moves and one after, null once on leave, nothing read without a handler),
  `remote-pointers.test.js` (the list, a pointer on its part or at the model point, the edge arrow, the settled solid
  or hollow look and face tint, a caught failure) and `live-pointers-mounted.test.js` (the event in the mounted engine,
  a view's model point only, the id buffer read no more often without a handler, a part-local point on the part after
  explode, `commands.remotePointers.set`).
- opencascade-placeholder-name: `part-names.test.js` (the one part name rule (`readableName`): an exporter's placeholder ("Open CASCADE STEP
  translator 7.9 1") reads as no name, so the tree's top line shows the file's name and a part reads "Part"; a saved
  pin's label too), and a line in `mount.test.js` (the box fixture's top line reads its file name).

What jsdom cannot show (layout, WebGL, camera motion, GPU memory) is checked on the development test page, `/lab-test`
(`node scripts/lab-fixtures.mjs` makes its fixtures).
