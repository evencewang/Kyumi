// @vitest-environment node
// speed-up-cad-viewer-frames: the three-cad-viewer 5.0.7 members camera-move-savings.js reads, found in the installed
// library the way the externalization pin finds it (three-cad-viewer-externals.test.js). A library bump that drops or
// renames one fails here, beside the hash pin.
import fs from 'node:fs'
import { describe, expect, it } from 'vitest'

import { libraryFiles } from '../scripts/derive-three-cad-viewer-externals.mjs'

describe('the three-cad-viewer members this change reads are in the installed library (design Decision 7)', () => {
  it('finds every anchor in the pinned dist file', () => {
    const code = fs.readFileSync(libraryFiles().esm, 'utf8')
    for (const anchor of [
      '_setBit(id, bit, on) {',
      'clear() {\n        this.data.fill(0);',
      'setPickVertices(points) {',
      'this._capUnits = [...unitsBySolid.values()];',
      'unit = { solid: group, stencilGroups: [], capMeshes: [], radiusPx: 0 };',
      'this.rendered.clipping.cull(this.rendered.camera.getCamera(), this.state.get("cadWidth"), this.state.get("height"), this.renderer.localClippingEnabled);',
      'this.hasAnimationLoop = false;',
      'highlightPoints.renderOrder = 1000;',
      'const COMPONENT_ID_ATTRIBUTE = "componentId";',
      'get clipping() {',
      'PlaneMesh.matrix.lookAt(this.position, this.plane.normal, this.up);',
      'this.translateZ(this.plane.constant);',
    ]) expect(code.includes(anchor), anchor).toBe(true)
  })
})
