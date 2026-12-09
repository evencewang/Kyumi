// The tools that wait for the index are dimmed with one reason (attach-cad-index-after-view tasks 3.1 to 3.6; design
// Decisions 2, 7 and 9; contracts Part C, C7): every row of Decision 7's table, from its button, its key, its right-click
// menu item and the view sheet, on a view; and none of it on a full load.
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { INDEXING_ACTIONS, INDEXING_MENU_ITEMS, INDEXING_PANELS } from '../src/indexing-gates.js'
import { INDEXING_TOOLS, indexingReason } from '../src/indexing-reasons.js'
import { buttonStates, clickTreeRow, menuRows, openGroundMenu, openTreeRowMenu, pressKey, settle, viewBytes, WAITING_BUTTONS } from './support/indexing.js'
import { modelState, mountViewer, until } from './support/mount.js'
import { createServiceSpies, displayResponse, fixtureBytes, loadRequest, serviceCalls } from './support/services.js'

vi.mock('three-cad-viewer', () => import('./support/three-cad-viewer-stand-in.js'))

let mounted = null
afterEach(async () => {
  // A full load's own follow-up work (its face tools' capability answer) runs before the viewer goes.
  if (mounted) await settle(60)
  mounted?.unmount()
  mounted = null
})

const why = (tool) => indexingReason(INDEXING_TOOLS[tool])

// Decision 7's table, by control: the tool each waits with. The two Section buttons keep `disabled` and `title`.
const DIMMED = {
  'pill-measure': 'measure', 'pill-measure-menu': 'measure', 'tool-snap': 'snapping', 'tool-snap-settings': 'snapping',
  'pill-place': 'placePin', 'pill-place-menu': 'placePin', 'tool-gdt': 'gdt', 'tool-gdt-settings': 'gdt',
  'tool-annotate': 'annotate', 'tool-annotate-settings': 'annotate', 'pill-normal': 'normalTo', 'view-normal': 'normalTo',
  'view-sheet-normal': 'normalTo', 'tool-properties': 'properties', 'tool-annots': 'annotations',
}
const DISABLED = { 'section-from-selected': 'faceSection', 'section-pick-face': 'faceSection' }
// Decision 7's keys, each with the tool whose reason it says, and how it is answered.
const KEYS = [
  ['m', 'measure', 'the pill\'s dead button'], ['k', 'measure', 'the guard, no button'], ['Shift+S', 'snapping', 'the guard'],
  ['c', 'placePin', 'the pill\'s dead button'], ['g', 'gdt', 'the guard'], ['a', 'annotate', 'the guard'], ['n', 'normalTo', 'the pill\'s dead button'],
  ['p', 'properties', 'the guard'], ['Shift+G', 'annotations', 'the guard'], [']', 'pins', 'the guard, no button'], ['[', 'pins', 'the guard, no button'],
]

async function load(bytes, request = {}, services = createServiceSpies({ model: { load: vi.fn(async () => displayResponse(bytes)) } })) {
  mounted = mountViewer({ services })
  await mounted.viewer.ready
  await mounted.viewer.load(loadRequest(request))
  await until(() => ['viewing', 'ready'].includes(modelState(mounted.events)), { what: 'the model' })
  await settle(80)
  return mounted
}
const loadView = (bytes = viewBytes()) => load(bytes, { indexing: true })
const loadFull = () => load(fixtureBytes())

const button = (id) => mounted.root.querySelector(`#${id}`)
const tooltip = () => mounted.root.querySelector('.row-tooltip-now')
const shownReason = () => (tooltip().hidden ? null : tooltip().textContent)
const line = () => mounted.viewer.test.notice.text
/** What a tool being started would change. */
const armed = () => {
  const test = mounted.viewer.test
  return { mode: test.mode, placing: test.commentArmed, dropdown: test.toolRow.open, docked: test.toolRow.docked, gdt: test.gdt.placing, annotate: test.annotate.armed,
    snapping: test.snapping.enabled, sectionPick: test.selection.sectionPickArmed, placePinMenu: test.placePinMenu.open }
}
const AT_REST = { mode: null, placing: false, dropdown: null, docked: null, gdt: null, annotate: false, snapping: true, sectionPick: false, placePinMenu: false }

describe('on a view every control of a waiting tool is dimmed with its reason (tasks 3.1 and 3.2)', () => {
  it('covers every control of Decision 7\'s table', () => {
    expect([...Object.keys(DIMMED), ...Object.keys(DISABLED)].sort()).toEqual([...WAITING_BUTTONS].sort())
  })

  it('each button carries aria-disabled, the reason and its description; the Section buttons stay disabled with it as their title', async () => {
    await loadView()
    for (const [id, tool] of Object.entries(DIMMED)) {
      const control = button(id)
      expect(control.getAttribute('aria-disabled'), id).toBe('true')
      expect(control.dataset.reason, id).toBe(why(tool))
      expect(control.getAttribute('aria-description'), id).toBe(why(tool))
      expect(control.disabled, id).toBe(false) // a disabled button could not say why
    }
    for (const [id, tool] of Object.entries(DISABLED)) {
      expect(button(id).disabled, id).toBe(true)
      expect(button(id).title, id).toBe(why(tool))
    }
    // A split whose main half waits is drawn dead, tail included; Section and Explode stay as they are.
    for (const tool of ['snap', 'gdt', 'annotate']) expect(mounted.root.querySelector(`.x-split[data-tool="${tool}"]`).classList.contains('is-disabled')).toBe(true)
    expect(button('tool-section').getAttribute('aria-disabled')).toBeNull()
    expect(button('tool-section-settings').getAttribute('aria-disabled')).toBeNull()
    expect(button('tool-display').getAttribute('aria-disabled')).toBeNull()
    // The cut surfaces stay unfilled, and the Section card says why.
    expect(mounted.root.querySelector('#section-note').textContent).toBe('Cut surface fill is available when indexing finishes.')
    expect(why('measure')).toBe('Measure is available when indexing finishes.')
  })

  it('a hover says the reason beside the control, and a press says it and starts nothing', async () => {
    await loadView()
    for (const [id, tool] of Object.entries(DIMMED)) {
      if (id === 'view-sheet-normal') continue // the phone's sheet says it on the line (below)
      const control = button(id)
      control.dispatchEvent(new Event('pointerenter'))
      expect(shownReason(), `${id} hover`).toBe(why(tool))
      control.dispatchEvent(new Event('pointerleave'))
      expect(shownReason(), `${id} leave`).toBeNull()
      control.click()
      expect(armed(), `${id} press`).toEqual(AT_REST)
      // Place Pin's chevron swallows its own dead click (pill.js); every other control says why again at the press.
      if (id !== 'pill-place-menu') expect(shownReason(), `${id} press`).toBe(why(tool))
      control.dispatchEvent(new Event('pointerleave'))
    }
    expect(mounted.errors).toEqual([])
  })

  it('a waiting dropdown does not open: from its tail, its icon, the Measure chevron or the handle', async () => {
    await loadView()
    const { test } = mounted.viewer
    for (const key of Object.keys(INDEXING_PANELS)) {
      test.openDropdown(key)
      expect(test.toolRow.open, key).toBeNull()
    }
    // The dropdowns that need no index open as always.
    for (const key of ['section', 'explode', 'appearance', 'settings', 'selection']) {
      test.openDropdown(key)
      expect(test.toolRow.open, key).toBe(key)
    }
  })

  it('More\'s rows for the waiting tools are dead with their reason, and open nothing', async () => {
    await loadView()
    const { test } = mounted.viewer
    // A row too narrow for its tools: everything but Section moves into More.
    const row = mounted.root.querySelector('#tool-row')
    Object.defineProperty(row, 'clientWidth', { configurable: true, get: () => 320 })
    Object.defineProperty(row, 'scrollWidth', { configurable: true, get: () => 2000 })
    test.runAction('see-through') // any sync refits the row
    expect(test.toolRow.hidden).toEqual(expect.arrayContaining(['snap', 'gdt', 'annotate', 'annots', 'properties']))
    button('tool-row-more').click()
    expect(test.toolRow.open).toBe('more')
    const rows = Object.fromEntries([...mounted.root.querySelectorAll('#row-more-menu [data-more-tool]')].map((item) => [item.dataset.moreTool, item]))
    for (const [key, tool] of [['snap', 'snapping'], ['gdt', 'gdt'], ['annotate', 'annotate'], ['annots', 'annotations'], ['properties', 'properties']]) {
      expect(rows[key].getAttribute('aria-disabled'), key).toBe('true')
      expect(rows[key].getAttribute('aria-description'), key).toBe(why(tool))
      rows[key].click()
      expect(test.toolRow.open, key).toBe('more')
      expect(shownReason(), key).toBe(why(tool))
    }
    for (const key of ['explode', 'selection', 'appearance', 'settings']) expect(rows[key].getAttribute('aria-disabled'), key).toBeNull()
    rows.appearance.click()
    expect(test.toolRow.open).toBe('appearance')
  })
})

describe('on a view every waiting action says its reason and starts nothing (task 3.3)', () => {
  it('covers every action of the gate map', () => {
    expect(Object.keys(INDEXING_ACTIONS).sort()).toEqual(['annotate', 'annotations-list', 'comment', 'gdt', 'keep', 'measure', 'next-pin', 'normal-to',
      'previous-pin', 'properties', 'snap-toggle'])
  })

  it.each(KEYS)('the key %s says the reason of %s on the line (%s)', async (chord, tool) => {
    await loadView()
    const rest = line()
    expect(rest).toBe('box-mm.step: 1 part, 6 faces, 12 edges (mm)')
    pressKey(chord)
    expect(line()).toBe(why(tool))
    expect(armed()).toEqual(AT_REST)
    expect(mounted.errors).toEqual([])
  })

  it('the keys of the tools that need no index still run', async () => {
    await loadView()
    const { test } = mounted.viewer
    pressKey('s')
    expect(test.toolRow.open).toBe('section')
    pressKey('d')
    expect(test.toolRow.open).toBe('appearance')
    pressKey('d')
    pressKey('t')
    expect(test.seeThrough.global).toBe(true)
    pressKey('Shift+V')
    expect(line()).toBe('Selection Mode: Vertices only')
  })

  it('the view sheet\'s Normal to says it on the line, and the view pill\'s beside its button', async () => {
    await loadView()
    button('view-sheet-normal').click()
    expect(line()).toBe(why('normalTo'))
    expect(shownReason()).toBeNull()
    button('view-normal').click()
    expect(shownReason()).toBe(why('normalTo'))
  })

  it('a host\'s commands are answered as their keys: startPlace arms nothing, next and prev step nowhere', async () => {
    await loadView()
    const { commands } = mounted.viewer
    commands.pins.startPlace()
    expect(armed()).toEqual(AT_REST)
    expect(line()).toBe(why('placePin'))
    commands.pins.startPlace({ issueId: 'issue-1' })
    expect(armed()).toEqual(AT_REST)
    commands.pins.next()
    expect(line()).toBe(why('pins'))
    commands.pins.prev()
    expect(line()).toBe(why('pins'))
    expect(mounted.viewer.test.runAction('measure')).toBe(false)
    expect(mounted.viewer.test.runAction('fit')).not.toBe(false)
  })

  it('no waiting action reaches the host or the measuring service', async () => {
    await loadView()
    for (const [chord] of KEYS) pressKey(chord)
    for (const id of Object.keys(DIMMED)) button(id).click()
    await settle(80)
    expect(Object.keys(serviceCalls(mounted.services)).filter((member) => /^(geometry|measurements|pins|annotations)\./.test(member))).toEqual([])
  })
})

describe('on a view the waiting menu items are disabled with their reason (task 3.4)', () => {
  it('covers every menu item of the gate map', () => {
    expect(Object.keys(INDEXING_MENU_ITEMS).sort()).toEqual(['comment', 'measure', 'normal-to', 'properties'])
  })

  it('the ground menu: Normal to, and with a selection Measure and Place Pin; choosing one does nothing', async () => {
    await loadView()
    openGroundMenu(mounted.root)
    expect(menuRows(mounted.root)).toEqual([
      ['fit-all', true, null], ['view-default', true, null], ['show-all', false, null], ['zoom-selection', false, null],
      ['normal-to', false, why('normalTo')],
    ])
    mounted.viewer.commands.escape()
    clickTreeRow(mounted.root)
    openGroundMenu(mounted.root)
    const rows = Object.fromEntries(menuRows(mounted.root).map(([action, enabled, reason]) => [action, [enabled, reason]]))
    expect(rows.measure).toEqual([false, why('measure')])
    expect(rows.comment).toEqual([false, why('placePin')])
    expect(rows['normal-to']).toEqual([false, why('normalTo')])
    expect(rows.hide).toEqual([true, null])
    for (const action of ['measure', 'comment', 'normal-to']) mounted.root.querySelector(`#selection-context-menu [data-action="${action}"]`).click()
    expect(armed()).toEqual(AT_REST)
    // The Normal to preflight is skipped: the reason is not overwritten once the face check would have answered.
    await settle(60)
    expect(menuRows(mounted.root).find(([action]) => action === 'normal-to')).toEqual(['normal-to', false, why('normalTo')])
  })

  it('the tree row\'s menu: Properties; the row\'s other items work', async () => {
    await loadView()
    openTreeRowMenu(mounted.root)
    expect(menuRows(mounted.root)).toEqual([['hide', true, null], ['make-transparent', true, null], ['zoom-selection', true, null], ['properties', false, why('properties')]])
    mounted.root.querySelector('#selection-context-menu [data-action="properties"]').click()
    expect(armed()).toEqual(AT_REST)
    mounted.root.querySelector('#selection-context-menu [data-action="hide"]').click()
    expect(mounted.viewer.test.inspection.visibility).toEqual([['/model/solid-1', false]])
  })
})

describe('the additions stylesheet (task 3.5; design Decision 9)', () => {
  const sheet = fs.readFileSync(path.join(__dirname, '..', 'cad-engine-additions.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  // Each rule's selectors, without the hover state (jsdom has no pointer).
  const every = [...new Set(sheet.split('}').map((rule) => rule.split('{')[0]).join(',').split(',').map((selector) => selector.trim().replace(/:hover/g, ''))
    .filter(Boolean))]
  // A later change's rules are that change's to test: the status strip slot's three (show-cad-indexing-progress,
  // status-strip-slot.test.js) and card 01a's list tiles, bins and Done, with card 01b's locked More rows (KYU-275,
  // annotations-delete.test.js), and card 01d's focus ring neutralisers out of keyboard navigation mode (KYU-275,
  // focus-nav.test.js), and view-cube-axes G3's view cube (.vc, view-cube.test.js) and G2b's Settings › Model note and greyed
  // rows (orientation-settings.test.js), and G5a's menu row kinds and phone sheet (context-menu-rows.test.js), and G5b's Up
  // axis and Front lists (cube-settings.test.js), and checkpoint 4's back row of those lists on the phone sheet
  // (context-menu-rows.test.js), and the review fix's greyed menu rows without a hover tint (context-menu-rows.test.js),
  // and the others' pointers over the model (add-live-presence, remote-pointers.test.js).
  // Every other rule of the sheet is one of this change's dimmed looks.
  const LATER = /\.status-strip-slot|\.gt-ltile|\.gt-lacts?\b|\.gt-bin|\.xa-done|\.xa-rw\[aria-disabled|^\.kcv:not\(\.is-kbd-nav\) |^\.kcv \.vc(\b|[ .-])|\.x-note-line|\.x-line-off|^\.kcv \.selection-context-menu( \.context-(switch|segments|block|back)| \.row\.context-action\.is-disabled|\.is-sheet|\.context-submenu:has\(\[data-action\^="cube-)|\.remote-pointer/
  const selectors = every.filter((selector) => !LATER.test(selector))

  it('is written under .kcv, and every rule is selected by aria-disabled', () => {
    expect(selectors.length).toBeGreaterThanOrEqual(6)
    for (const selector of every) expect(selector, selector).toMatch(/^\.kcv(:not\(\.is-kbd-nav\))? /)
    for (const selector of selectors) expect(selector, selector).toContain('[aria-disabled=true]')
  })

  it('matches no element after a full load, and each rule matches one on a view', async () => {
    await loadFull()
    for (const selector of selectors) expect(document.querySelectorAll(selector), selector).toHaveLength(0)
    mounted.unmount()
    await loadView()
    for (const selector of selectors) expect(document.querySelectorAll(selector).length, selector).toBeGreaterThan(0)
  })
})

describe('a full load dims nothing, and a view\'s reasons clear without a trace (tasks 3.1 and 3.2)', () => {
  it('a full load over a view leaves every control as a full load leaves it, and takes a shown reason away', async () => {
    await loadFull()
    const today = buttonStates(mounted.root)
    const note = mounted.root.querySelector('#section-note').textContent
    mounted.unmount()
    // A view, with a reason showing beside Properties.
    const services = createServiceSpies({ model: { load: vi.fn().mockImplementationOnce(async () => displayResponse(viewBytes())).mockImplementation(async () => displayResponse()) } })
    await load(null, { indexing: true }, services)
    expect(buttonStates(mounted.root)).not.toEqual(today)
    button('tool-properties').dispatchEvent(new Event('pointerenter'))
    expect(shownReason()).toBe(why('properties'))
    // The same file loads in full: ready, and no control keeps an attribute of the view.
    await mounted.viewer.load(loadRequest())
    await until(() => modelState(mounted.events) === 'ready', { what: 'the full model' })
    await settle(80)
    expect(mounted.viewer.test.indexing).toBeNull()
    expect(buttonStates(mounted.root)).toEqual(today)
    expect(mounted.root.querySelector('#section-note').textContent).toBe(note)
    expect(shownReason()).toBeNull()
    for (const tool of ['snap', 'gdt', 'annotate']) expect(mounted.root.querySelector(`.x-split[data-tool="${tool}"]`).classList.contains('is-disabled')).toBe(false)
    pressKey('m')
    expect(mounted.viewer.test.mode).toBe('measure')
  })
})
