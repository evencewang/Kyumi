// Shapes, pins, cap faces and models for the pick-window tests (use-measured-pick-window): small enough to read, with the
// distances the cases need, and the box fixture with some of its faces retyped as B-spline faces.
import { decodeDisplay } from '../../src/display-format.js'
import { indexProfilePart } from '../../src/cap-profile.js'
import { fixtureBytes } from './services.js'

/** The box fixture's one part (fixtures/PROVENANCE.md): 25.4 x 50.8 x 76.2 mm, faces x = 0 (0), x = 25.4 (1), y = 0 (2),
 * y = 50.8 (3), z = 0 (4), z = 76.2 (5), all planar as converted. */
export const BOX_PART = '/model/solid-1'
export const BOX_BUNDLE = '59d2f4faf4e79a0251bd9c79ae034f574c9317bfb9becd48333cae4139ba672c'

/** GeomAbs surface types (OCCT GeomAbs_SurfaceType): 0 plane, 1 cylinder, 6 B-spline surface. */
export const PLANE = 0
export const CYLINDER = 1
export const BSPLINE = 6

/** One planar triangle facing +z (face 0), one edge along its lower side (edge 0), one vertex at its corner (vertex 0). */
export const triangleShape = (faceTypes = [PLANE]) => ({
  vertices: [-10, -10, 0, 10, -10, 0, 0, 10, 0],
  triangles: [0, 1, 2],
  triangles_per_face: [1],
  segments_per_edge: [1],
  edges: [-10, -10, 0, 10, -10, 0],
  obj_vertices: [-10, -10, 0],
  face_types: faceTypes,
})

/** A stored pin from an earlier conversion (another generation and topology), so its entity is looked for again. */
export function oldPin({ target = 'face', position, normal = [0, 0, 1], toleranceMm, partId = 'p', index = 0 } = {}) {
  const kind = target === 'face' ? 'face' : target === 'vertex' ? 'vertex' : 'edge'
  return {
    position: { x: position[0], y: position[1], z: position[2] },
    normal: { x: normal[0], y: normal[1], z: normal[2] },
    anchor: { target, partId, entity: { kind, index }, generation: 'old', topology: 'old-digest',
      ...(toleranceMm === undefined ? {} : { toleranceMm }) },
  }
}

/** A part of the open model for resolvePinAnchor: its topology changed since the pin was placed. */
export const openPart = (shape = triangleShape()) => ({ topologyDigest: 'new-digest', shape })

/** A square cap face 10 mm wide on the X plane (x = 0), its outline from (0, 0, 0) to (0, 10, 10), indexed. */
export const squareCap = (partId = 'p') => indexProfilePart({
  partId, available: true,
  faces: [{ index: 0, planeIndex: 0, normal: [1, 0, 0], centroidMm: [0, 5, 5], areaMm2: 100, vertices: [],
    loops: [{ outer: true, edges: [{ index: 0, polylineMm: [[0, 0, 0], [0, 10, 0], [0, 10, 10], [0, 0, 10], [0, 0, 0]] }] }] }],
}, ['X'])

/**
 * The box fixture's bytes with its faces' surface types replaced (`faceTypes`, six GeomAbs values): the display file is
 * decoded once to find the `face_types` view, which points into the file's own buffer, and the bytes are changed there.
 */
export function boxBytesWithFaceTypes(faceTypes) {
  const source = fixtureBytes()
  // A copy in this realm's ArrayBuffer (decodeDisplay checks `instanceof ArrayBuffer`; a Node Buffer's is another realm's).
  const buffer = new ArrayBuffer(source.byteLength)
  new Uint8Array(buffer).set(source)
  const view = decodeDisplay(buffer).shapes.parts[0].shape.face_types
  if (view.length !== faceTypes.length) throw new Error(`The box has ${view.length} faces.`)
  faceTypes.forEach((type, index) => { view[index] = type })
  return new Uint8Array(buffer)
}

/** A deviation sidecar (restapi deliver-cad-deviation-sidecar) for the box: `faces` as [face, deviationMm] pairs. */
export function boxSidecar(faces = [], fields = {}) {
  return {
    bundleId: BOX_BUNDLE, generation: BOX_BUNDLE, algorithm: 'kyumi-deviation-v1',
    faces: faces.map(([face, deviationMm]) => ({ partId: BOX_PART, face, deviationMm })),
    ...fields,
  }
}
