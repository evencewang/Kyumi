// Shared pieces of the view-first tests (attach-cad-index-after-view): what a host pushes (a pin, a callout, a kept
// measurement), the keys and menus as a person uses them, and the controls a view dims (design Decision 7).
import { BOX_BUNDLE, BOX_PART } from './pick-window.js'
import { fixtureBytes } from './services.js'
import { editDisplayHeader, viewDisplay } from './view-display.js'

/** The box part's topology digest (fixtures/box-mm.kcb). */
export const BOX_DIGEST = '4308b98b61636b55da420d10f7e8b37a84fca3e07f4d2c44bebe50aa43f94fec'

/** Waits `ms` on real timers: the viewer's own timers, frames and promises run meanwhile. */
export const settle = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms))

/** A lab anchor on a face of the box, placed on this conversion unless `fields` say otherwise. */
export const anchorOn = (face = 1, fields = {}) => ({
  v: 1, frame: 'source-mm', target: 'face', snap: 'on-face', partId: BOX_PART, componentId: '/assembly/1', occurrenceLabel: '',
  entity: { kind: 'face', index: face }, topology: BOX_DIGEST, generation: BOX_BUNDLE, toleranceMm: 0.05, ...fields,
})

/** One stroke of a pin's drawings, on the x = 25.4 face. */
export const strokeOf = (id = 'stroke-1') => ({
  id, tool: 'pen', colour: '#e03131', width: 3, head: 'none', both: false,
  plane: { origin: { x: 25.4, y: 25.4, z: 38.1 }, normal: { x: 1, y: 0, z: 0 }, up: { x: 0, y: 0, z: 1 } },
  points: [[0, 0], [1, 1], [2, 0]], createdAt: '2026-10-01T00:00:00.000Z', by: null, parentId: null,
})

/** A host's pin (index.d.ts PinView) on the box's x = 25.4 face (face 1). */
export const pinView = (issueId, fields = {}) => ({
  issueId, version: 'v1', kind: 'finding', severity: 'major', title: `Pin ${issueId}`, raiser: { name: 'Test Person', initials: 'TP' },
  status: 'open', revision: 1, canMove: true, position: { x: 25.4, y: 25.4, z: 38.1 }, normal: { x: 1, y: 0, z: 0 }, anchor: anchorOn(1), ...fields,
})

/** A pin placed on an earlier conversion of the same part: another generation, the same topology digest. */
export const earlierPin = (issueId, fields = {}) => pinView(issueId, { anchor: anchorOn(1, { generation: 'an-earlier-conversion' }), ...fields })

/** A host's callout (index.d.ts AnnotationView): datum `letter` on the box's x = 25.4 face. */
export const datumView = (id, letter = 'A', fields = {}) => ({
  id, v: 1, type: 'datum', anchor: anchorOn(1), position: { x: 25.4, y: 25.4, z: 38.1 }, normal: { x: 1, y: 0, z: 0 }, boxOffset3d: null,
  leader: { enabled: true, end: 'auto' }, standard: 'asme', gdt: null, datum: { letter }, text: null, finish: null, weld: null, raisedBy: null,
  createdAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-10-01T00:00:00.000Z', semantic: null, version: 'v1', ...fields,
})

/** A kept measurement of the host's list (index.d.ts MeasurementRecord), made on `bundleId`. */
export const keptRecord = (bundleId = 'fixture-box-mm', fields = {}) => ({
  id: 1, bundleId, generation: BOX_BUNDLE, entities: [{ generation: BOX_BUNDLE, partId: BOX_PART, kind: 'edge', index: 0 }],
  result: { id: 'length', value: 25.4, unit: 'mm', label: 'Length' }, frame: null, method: null, toleranceMm: null, notes: [], kept: true, ...fields,
})

/** A keydown at the window, as the viewer's key handler hears it. `chord`: 'm', 'Shift+S', ']'. */
export function pressKey(chord) {
  const parts = chord.split('+')
  const key = parts.at(-1)
  const shiftKey = parts.includes('Shift')
  const letter = /^[a-z]$/i.test(key)
  window.dispatchEvent(new KeyboardEvent('keydown', {
    key: letter ? (shiftKey ? key.toUpperCase() : key.toLowerCase()) : key, code: letter ? `Key${key.toUpperCase()}` : key,
    shiftKey, bubbles: true, cancelable: true,
  }))
}

/** The controls design Decision 7 lists, by id: a view dims each, a full load leaves each as it is today. */
export const WAITING_BUTTONS = Object.freeze(['pill-measure', 'pill-measure-menu', 'tool-snap', 'tool-snap-settings', 'pill-place', 'pill-place-menu',
  'tool-gdt', 'tool-gdt-settings', 'tool-annotate', 'tool-annotate-settings', 'section-from-selected', 'section-pick-face', 'pill-normal', 'view-normal',
  'view-sheet-normal', 'tool-properties', 'tool-annots'])

/** Every attribute of an element but its id, by name. */
export const attributesOf = (element) => Object.fromEntries([...element.attributes].filter((attribute) => attribute.name !== 'id')
  .map((attribute) => [attribute.name, attribute.value]).sort(([a], [b]) => (a < b ? -1 : 1)))

/** The attributes of each control in `ids`, by id. */
export const buttonStates = (root, ids = WAITING_BUTTONS) => Object.fromEntries(ids.map((id) => [id, attributesOf(root.querySelector(`#${id}`))]))

/** The open right-click menu's rows: [action, enabled, reason line or null]. */
export const menuRows = (root) => [...root.querySelectorAll('#selection-context-menu [data-action]')]
  .map((row) => [row.dataset.action, row.getAttribute('aria-disabled') !== 'true', row.querySelector('.context-reason')?.textContent ?? null])

/** Opens the ground menu with the keyboard's menu key on the stage, as a person does. */
export function openGroundMenu(root) {
  const stage = root.querySelector('.lab-stage')
  stage.focus()
  stage.dispatchEvent(new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true, cancelable: true }))
}

/** Opens the first tree row's menu with the keyboard's menu key (the row is selected first, as the tree does). */
export function openTreeRowMenu(root, index = 0) {
  const item = root.querySelectorAll('#tree-host [role="treeitem"][data-component-id]')[index]
  item.focus()
  item.dispatchEvent(new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true, cancelable: true }))
}

/** Selects a tree row's component with a click on its row. */
export function clickTreeRow(root, index = 0) {
  root.querySelectorAll('#tree-host [role="treeitem"][data-component-id] > .x-tree-row')[index]
    .dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
}

// ---------------------------------------------------------------------------------------------------------------------
// Display files
// ---------------------------------------------------------------------------------------------------------------------

export const SECOND_PART = '/model/solid-2'

/**
 * The box fixture with its part a second time, 60 mm along x, as the converter writes a repeated part: `shape.instance`
 * (the first part and a 4x4 matrix) in place of its own drawn arrays. Two leaf components, so Isolate and Explode work.
 */
export function twoBoxBytes(bytes = fixtureBytes()) {
  return editDisplayHeader(bytes, (header) => {
    const payload = header.payload
    const [first] = payload.shapes.parts
    const { vertices: _vertices, normals: _normals, edges: _edges, ...connectivity } = first.shape
    const second = { ...structuredClone(first), id: SECOND_PART, name: 'Second box', componentId: '/assembly/2', topologyDigest: 'e'.repeat(64),
      shape: { ...structuredClone(connectivity), instance: { of: 0, matrix: [1, 0, 0, 60, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] } } }
    payload.shapes.parts.push(second)
    payload.snapGeometry[SECOND_PART] = structuredClone(payload.snapGeometry[first.id])
    payload.assemblyTree.partIds.push(SECOND_PART)
    payload.assemblyTree.children.push({ ...structuredClone(payload.assemblyTree.children[0]), id: '/assembly/2', name: 'Second box', partIds: [SECOND_PART] })
    payload.stats = { faces: 12, edges: 24, triangles: 24 }
  })
}

/** Another file: the same drawing under another name, source digest and bundle id, so its pins and callouts are its own. */
export function otherFileBytes(bytes = fixtureBytes()) {
  return editDisplayHeader(bytes, (header) => {
    header.payload.name = 'other'
    header.payload.bundleId = OTHER_BUNDLE
    header.payload.generation = OTHER_BUNDLE
    header.payload.contract.sourceDigest = 'd'.repeat(64)
  })
}
export const OTHER_BUNDLE = 'b'.repeat(64)

/** The view display of a full display's bytes (support/view-display.js): the final drawing, every index field null. */
export const viewBytes = (bytes = fixtureBytes()) => viewDisplay(bytes)
