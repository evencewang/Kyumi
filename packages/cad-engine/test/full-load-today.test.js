// Characterization of a full load as shipped (attach-cad-index-after-view task 1.1; design "Verification"), written
// against the unedited source before any engine edit: the model events, what the load asks of its host, every control a
// view will dim, and the tools behind them. The change keeps every case here as it is: a load that is not marked as a
// view behaves as before (spec "A full load is unchanged").
import { afterEach, describe, expect, it, vi } from 'vitest'

import { buttonStates, datumView, earlierPin, menuRows, openGroundMenu, openTreeRowMenu, pressKey, settle } from './support/indexing.js'
import { modelState, mountViewer, until } from './support/mount.js'
import { BOX_BUNDLE } from './support/pick-window.js'
import { createServiceSpies, loadRequest, serviceCalls } from './support/services.js'
import { callsTo } from './support/three-cad-viewer-stand-in.js'

vi.mock('three-cad-viewer', () => import('./support/three-cad-viewer-stand-in.js'))

let mounted = null
afterEach(async () => {
  // A full load's own follow-up work (its face tools' capability answer) runs before the viewer goes.
  if (mounted) await settle(60)
  mounted?.unmount()
  mounted = null
})

async function loadBox(services = createServiceSpies()) {
  mounted = mountViewer({ services })
  await mounted.viewer.ready
  await mounted.viewer.load(loadRequest())
  await until(() => modelState(mounted.events) === 'ready', { what: 'the box' })
  // The load's own follow-up work (the face tools' and Measure's capability answers) has run.
  await settle(120)
  return mounted
}

// Every control design Decision 7 lists, as a full load of the box leaves it (recorded from the unedited source): dead
// only where it is today, with today's reason, and with no attribute today's markup lacks.
const TODAY = {
  'pill-measure': { 'aria-keyshortcuts': 'M', 'aria-pressed': 'false', class: 'btn btn-ghost is-frame pill-tool', 'data-tip': 'Measure', 'data-tip-keys': 'M', 'data-tip-pos': 'above', type: 'button' },
  'pill-measure-menu': { 'aria-controls': 'measure-settings', 'aria-expanded': 'false', 'aria-haspopup': 'true', 'aria-label': 'Measure settings', class: 'btn btn-ghost is-frame pill-chevron', 'data-tip': 'Measure settings', 'data-tip-pos': 'above', type: 'button' },
  'tool-snap': { 'aria-label': 'Snap', 'aria-pressed': 'true', class: 'btn btn-secondary is-frame tool-button split-main', 'data-reason-attached': 'true', 'data-tip': 'Snap', 'data-tip-keys': 'Shift+S', 'data-tip-pos': 'below', type: 'button' },
  'tool-snap-settings': { 'aria-controls': 'snap-settings', 'aria-expanded': 'false', 'aria-haspopup': 'menu', 'aria-label': 'Snap settings', class: 'btn btn-secondary is-frame split-tail', 'data-tip': 'Snap settings', 'data-tip-pos': 'below', type: 'button' },
  'pill-place': { 'aria-keyshortcuts': 'C', 'aria-pressed': 'false', class: 'btn btn-ghost is-frame pill-tool', 'data-tip': 'Place Pin', 'data-tip-keys': 'C', 'data-tip-pos': 'above', type: 'button' },
  'pill-place-menu': { 'aria-controls': 'place-pin-menu', 'aria-expanded': 'false', 'aria-haspopup': 'dialog', 'aria-label': 'Place Pin menu', class: 'btn btn-ghost is-frame pill-chevron', 'data-tip': 'Place Pin menu', 'data-tip-pos': 'above', type: 'button' },
  'tool-gdt': { 'aria-keyshortcuts': 'G', 'aria-label': 'GD&T', 'aria-pressed': 'false', class: 'btn btn-secondary is-frame tool-button split-main', 'data-reason-attached': 'true', 'data-tip': 'GD&T', 'data-tip-keys': 'G', 'data-tip-pos': 'below', type: 'button' },
  'tool-gdt-settings': { 'aria-controls': 'gdt-settings', 'aria-expanded': 'false', 'aria-label': 'GD&T settings', class: 'btn btn-secondary is-frame split-tail', 'data-tip': 'GD&T settings', 'data-tip-pos': 'below', type: 'button' },
  'tool-annotate': { 'aria-keyshortcuts': 'A', 'aria-label': 'Annotate', 'aria-pressed': 'false', class: 'btn btn-secondary is-frame tool-button split-main', 'data-reason-attached': 'true', 'data-tip': 'Annotate', 'data-tip-keys': 'A', 'data-tip-pos': 'below', type: 'button' },
  'tool-annotate-settings': { 'aria-controls': 'annotate-settings', 'aria-expanded': 'false', 'aria-label': 'Annotate settings', class: 'btn btn-secondary is-frame split-tail', 'data-tip': 'Annotate settings', 'data-tip-pos': 'below', type: 'button' },
  'section-from-selected': { class: 'btn btn-secondary is-frame', disabled: '', title: 'Select an original face first.', type: 'button' },
  'section-pick-face': { class: 'btn btn-secondary is-frame', disabled: '', title: 'Original face descriptors are unavailable from this service', type: 'button' },
  'pill-normal': { 'aria-description': 'Select an original face first.', 'aria-disabled': 'true', 'aria-keyshortcuts': 'N', class: 'btn btn-ghost is-frame pill-tool', 'data-reason': 'Select an original face first.', 'data-reason-attached': 'true', 'data-tip': 'Normal to', 'data-tip-keys': 'N', 'data-tip-pos': 'above', type: 'button' },
  'view-normal': { 'aria-description': 'Select an original face first.', 'aria-disabled': 'true', 'aria-keyshortcuts': 'N', 'aria-label': 'Normal to', class: 'btn btn-ghost is-frame x-vbtn', 'data-reason': 'Select an original face first.', 'data-reason-attached': 'true', 'data-tip': 'Normal to', 'data-tip-keys': 'N', 'data-tip-pos': 'left', 'data-view-key': 'normal', type: 'button' },
  'view-sheet-normal': { 'aria-description': 'Select an original face first.', 'aria-disabled': 'true', 'aria-keyshortcuts': 'N', 'aria-label': 'Normal to', class: 'btn btn-ghost is-frame x-vbtn', 'data-reason': 'Select an original face first.', 'data-view-key': 'normal', type: 'button' },
  'tool-properties': { 'aria-controls': 'properties-settings', 'aria-expanded': 'false', 'aria-haspopup': 'true', 'aria-label': 'Properties', class: 'btn btn-secondary icon-btn is-frame row-icon', 'data-tip': 'Properties', 'data-tip-keys': 'P', 'data-tip-pos': 'below', type: 'button' },
  'tool-annots': { 'aria-controls': 'annotations-panel', 'aria-expanded': 'false', 'aria-haspopup': 'true', 'aria-label': 'Annotations', class: 'btn btn-secondary icon-btn is-frame row-icon', 'data-tip': 'Annotations', 'data-tip-keys': 'Shift+G', 'data-tip-pos': 'below', type: 'button' },
}

describe('a full load as shipped', () => {
  it('fires loading, then ready with the payload\'s name and bundle id, and draws the scene once', async () => {
    await loadBox()
    expect(mounted.events).toEqual([
      { state: 'loading', name: 'box-mm.step' },
      { state: 'ready', name: 'box-mm.step', bundleId: BOX_BUNDLE },
    ])
    expect(callsTo('Viewer.render')).toHaveLength(1)
    expect(callsTo('Viewer.clear')).toHaveLength(1)
    expect(mounted.root.querySelector('#lab-body').dataset.frameState).toBeUndefined()
    expect(mounted.viewer.test.notice.text).toBe('box-mm.step: 1 part, 6 faces, 12 edges (mm)')
    expect(mounted.viewer.commands.camera.get()).toMatchObject({ projection: 'orthographic' })
    expect(mounted.errors).toEqual([])
  })

  it('asks the host exactly this: the display, the service\'s capabilities twice, the kept list once after ready', async () => {
    const services = createServiceSpies()
    let keptReadAtReady = null
    mounted = mountViewer({ services })
    mounted.viewer.on('model', (event) => { if (event.state === 'ready') keptReadAtReady = services.measurements.load.mock.calls.length })
    await mounted.viewer.ready
    await mounted.viewer.load(loadRequest())
    await settle(120)
    const counts = Object.fromEntries(Object.entries(serviceCalls(services)).map(([member, calls]) => [member, calls.length]))
    expect(counts).toEqual({
      'model.load': 1, 'geometry.health': 2, 'measurements.load': 1,
      'settings.person': 13, 'settings.file': 2, 'theme.current': 3, 'theme.subscribe': 1, 'host.setMode': 1, 'host.user': 1,
    })
    // The kept list is read after the host has heard ready (LabViewerHost reads the camera and pushes its pins there).
    expect(keptReadAtReady).toBe(0)
  })

  it('leaves every control a view will dim as it is today', async () => {
    await loadBox()
    expect(buttonStates(mounted.root)).toEqual(TODAY)
    expect(mounted.root.querySelector('#section-note').textContent).toBe('Click a plane colour to change it.')
  })

  it('starts each tool from its key: M, C, P, Shift+G, Shift+S, G and A; K, ] and N say today\'s words', async () => {
    await loadBox()
    const test = mounted.viewer.test
    const line = () => test.notice.text
    pressKey('m')
    expect(test.mode).toBe('measure')
    pressKey('m')
    expect(test.mode).toBeNull()
    pressKey('c')
    expect(test.commentArmed).toBe(true)
    pressKey('c')
    expect(test.commentArmed).toBe(false)
    pressKey('p')
    expect(test.toolRow.open).toBe('properties')
    pressKey('p')
    pressKey('Shift+G')
    expect(test.toolRow.open).toBe('annots')
    pressKey('Shift+G')
    expect(test.toolRow.open).toBeNull()
    pressKey('Shift+S')
    expect(test.snapping.enabled).toBe(false)
    expect(line()).toBe('Snapping off.')
    pressKey('Shift+S')
    expect(test.snapping.enabled).toBe(true)
    pressKey('g')
    expect(test.gdt.placing).toBe('gdt')
    mounted.viewer.commands.escape()
    expect(test.gdt.placing).toBeNull()
    pressKey('a')
    expect(test.annotate.armed).toBe(true)
    mounted.viewer.commands.escape()
    expect(test.annotate.armed).toBe(false)
    // Keep with nothing measured is dead with no words; stepping with no pin and Normal to with no face say why.
    const before = line()
    pressKey('k')
    expect(line()).toBe(before)
    pressKey(']')
    expect(line()).toBe('No pins to step through.')
    pressKey('n')
    expect(line()).toBe('Select an original face first.')
    expect(mounted.errors).toEqual([])
  })

  it('draws the ground menu and the tree row\'s menu with today\'s items', async () => {
    await loadBox()
    openGroundMenu(mounted.root)
    expect(menuRows(mounted.root)).toEqual([
      ['fit-all', true, null], ['view-default', true, null], ['show-all', false, null], ['zoom-selection', false, null],
      ['normal-to', false, 'Right-click a face to use this'],
    ])
    mounted.viewer.commands.escape()
    openTreeRowMenu(mounted.root)
    expect(menuRows(mounted.root)).toEqual([['hide', true, null], ['make-transparent', true, null], ['zoom-selection', true, null], ['properties', true, null]])
    // With the row selected the ground menu offers the selection's actions too.
    mounted.viewer.commands.escape()
    openGroundMenu(mounted.root)
    expect(menuRows(mounted.root).filter(([action]) => ['measure', 'comment', 'normal-to'].includes(action))).toEqual([
      ['normal-to', false, 'Right-click a face to use this'], ['measure', false, null], ['comment', false, 'Right-click a part first'],
    ])
  })

  it('keeps and resolves what the host pushes after ready: a pin by its digest, a callout in the list', async () => {
    const services = createServiceSpies()
    await loadBox(services)
    const { commands, test } = mounted.viewer
    commands.pins.replace([earlierPin('issue-1')])
    commands.annotations.replace([datumView('datum-a')])
    expect(test.pins.map((pin) => pin.id)).toEqual(['issue-1'])
    expect(test.pinAnchors['issue-1']).toMatchObject({ state: 'same-digest', entity: { kind: 'face', index: 1 } })
    expect(test.gdt.items.map((item) => item.id)).toEqual(['datum-a'])
    expect(mounted.root.querySelectorAll('.pin-marker')).toHaveLength(1)
    await settle(60)
    expect(services.annotations.save).not.toHaveBeenCalled()
    expect(services.annotations.remove).not.toHaveBeenCalled()
    expect(mounted.errors).toEqual([])
  })
})
