// Card 01a (KYU-275, picks 1A 2C 4A 5A 6A): deleting callouts and drawings after placing them. The Annotations list's
// tiles carry Edit and Delete beside the row; a saved callout's bar and reopened drawings end with a red bin after
// Cancel; an edit that changed nothing closes without a question; the Delete key removes the callout from its emptied
// main field; a refused delete says so; without the right to edit the file every one of these is greyed and does nothing.
import * as THREE from 'three'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { createAnnotateBar, NO_EDIT_RIGHTS as BAR_NO_EDIT_RIGHTS } from '../src/annotate-bar.js'
import { DEFAULT_SETTINGS, moreRows, NO_EDIT_RIGHTS as MENU_NO_EDIT_RIGHTS } from '../src/annotate-menu.js'
import { barsHTML, barModel } from '../src/gdt-bars.js'
import { listHTML, listModel, NO_EDIT_RIGHTS } from '../src/annotations-list.js'
import { newContent } from '../src/annotation-model.js'
import { annotationDeleteFailedLine } from '../src/annotation-sync.js'
import { annotationMenuItems } from '../src/context-menus.js'
import { datumView, pinView, pressKey, settle, strokeOf } from './support/indexing.js'
import { modelState, mountViewer, until } from './support/mount.js'
import { createServiceSpies, loadRequest } from './support/services.js'

vi.mock('three-cad-viewer', () => import('./support/three-cad-viewer-stand-in.js'))

const glyph = (name) => `<svg data-g="${name}"></svg>`
const frameView = (id, value = '0.1') => {
  const gdt = newContent('gdt', { usedLetters: [], standard: 'asme', units: 'mm' })
  gdt.rows[0].val = value
  return datumView(id, 'A', { type: 'gdt', datum: null, gdt })
}

describe('the list model and markup (1A, 6A)', () => {
  it('wraps each row in a tile with Edit and Delete beside it, never inside it', () => {
    const html = listHTML(listModel([datumView('datum-a')]), { glyph })
    const box = document.createElement('div')
    box.innerHTML = html
    const tile = box.querySelector('.gt-ltile')
    expect(tile.hasAttribute('data-annotation-row')).toBe(false)
    expect(tile.children[0].matches('button.gt-lrow[data-annotation-row="datum-a"]')).toBe(true)
    expect(box.querySelectorAll('button button')).toHaveLength(0)
    const acts = [...tile.querySelectorAll('.gt-lacts > button.gt-lact')]
    // Card 01b: each act's name says which row it acts on; its visible tooltip stays the verb.
    const title = listModel([datumView('datum-a')])[1].rows[0].title
    expect(title).toBeTruthy()
    expect(acts.map((act) => [act.dataset.annotationAct, act.dataset.annotationId, act.getAttribute('aria-label'), act.dataset.tip, act.getAttribute('aria-disabled')]))
      .toEqual([['edit', 'datum-a', `Edit ${title}`, 'Edit', null], ['delete', 'datum-a', `Delete ${title}`, 'Delete', null]])
  })

  it('greys the actions with the reason without the right to edit', () => {
    const box = document.createElement('div')
    box.innerHTML = listHTML(listModel([datumView('datum-a')]), { glyph, canEdit: false })
    for (const act of box.querySelectorAll('.gt-lact')) {
      expect(act.getAttribute('aria-disabled')).toBe('true')
      expect(act.dataset.tip).toBe(NO_EDIT_RIGHTS)
      expect(act.hasAttribute('data-reason')).toBe(false) // the tooltip shows only without data-reason (tooltip.js)
    }
  })

  it('adds the Drawings group after Callouts, one tile per pin with drawings, only while there are some', () => {
    expect(listModel([]).map((group) => group.key)).toEqual(['gdt', 'datums', 'callouts'])
    const groups = listModel([], { drawings: [{ id: 'p1', title: 'Something', count: 3, raiser: 'Alex Chen' }, { id: 'p2', title: 'Chamfer', count: 1, raiser: 'Alex Chen' }, { id: 'p3', title: 'None', count: 0 }] })
    expect(groups.map((group) => group.key)).toEqual(['gdt', 'datums', 'callouts', 'drawings'])
    const drawings = groups.at(-1)
    expect(drawings).toMatchObject({ label: 'Drawings', count: 2, empty: null })
    expect(drawings.rows.map((row) => [row.id, row.title, row.feature])).toEqual([['pin:p1', 'Something', '3 drawings · Alex Chen'], ['pin:p2', 'Chamfer', '1 drawing · Alex Chen']])
    const box = document.createElement('div')
    box.innerHTML = listHTML(groups, { glyph })
    expect(box.querySelector('[data-annotation-row="pin:p1"] .gt-lsym svg')).not.toBeNull()
    expect(box.querySelector('[data-annotation-act="delete"][data-annotation-id="pin:p2"]')).not.toBeNull()
  })
})

describe('the bar bin (2C) and the item menu', () => {
  const record = datumView('datum-a')
  const view = (fields) => ({ record, menu: null, usedLetters: [], validation: { block: false, warnings: [] }, model: barModel(record), ...fields })
  const host = (html) => { const box = document.createElement('div'); box.innerHTML = html; return box }

  it('ends a saved callout\'s bar with the red bin after Cancel, never a first draft\'s', () => {
    const saved = host(barsHTML(view({ saved: true })))
    const ends = [...saved.querySelector('.gt-bar').children].slice(-3)
    expect(ends.map((node) => node.dataset.gt || node.className)).toEqual(['cancel', 'xa-tsep', 'delete'])
    expect(saved.querySelector('.gt-bin').getAttribute('aria-label')).toBe('Delete')
    expect(host(barsHTML(view({ saved: false }))).querySelector('.gt-bin')).toBeNull()
  })

  it('greys the bin without the right to edit', () => {
    const bin = host(barsHTML(view({ saved: true, canEdit: false }))).querySelector('.gt-bin')
    expect([bin.getAttribute('aria-disabled'), bin.dataset.tip]).toEqual(['true', NO_EDIT_RIGHTS])
  })

  it('keeps one copy of the no-rights reason (card 01b)', () => {
    expect([NO_EDIT_RIGHTS, BAR_NO_EDIT_RIGHTS]).toEqual([MENU_NO_EDIT_RIGHTS, MENU_NO_EDIT_RIGHTS])
  })

  it('greys the menu\'s Delete with the reason as its tooltip', () => {
    expect(annotationMenuItems({}).at(-1)).toMatchObject({ id: 'annotation-delete', enabled: true })
    expect(annotationMenuItems({ canDelete: false }).at(-1)).toMatchObject({ id: 'annotation-delete', enabled: false, tip: NO_EDIT_RIGHTS })
  })

  it('says delete for a refused removal', () => {
    expect(annotationDeleteFailedLine(new Error('Forbidden'))).toBe('Could not delete the GD&T: Forbidden')
  })
})

describe('the drawing bar\'s bin (round 5, 3A)', () => {
  // The stand-in viewer draws no strokes, so the bar is drawn on its own here, from the controller's view.
  function drawBar(session, { menu = null } = {}) {
    const parts = Object.fromEntries(['slot', 'notice', 'bar', 'stage'].map((name) => { const element = document.createElement('div'); document.body.append(element); return [name, element] }))
    const on = { clear: vi.fn(), cancel: vi.fn(), discard: vi.fn(), closeMenu: vi.fn() }
    const created = createAnnotateBar({ doc: document, ...parts, on })
    created.render({ settings: DEFAULT_SETTINGS, hsv: [0, 0, 0], shown: true, menu, session: { canUndo: false, canRedo: false, sessionCount: 0, pinCount: 1, ...session } })
    return { bar: parts.bar, on }
  }

  it('ends reopened drawings\' bar with the bin after Cancel (clear all on this pin); a first drawing has none', () => {
    const { bar, on } = drawBar({ hadDrawings: true })
    const bin = bar.querySelector('.gt-bin[data-an="clear"]')
    expect([bin.getAttribute('aria-label'), bin.dataset.tip]).toEqual(['Delete all drawings on this pin', 'Delete all drawings on this pin'])
    expect([bin.previousElementSibling.className, bin.previousElementSibling.previousElementSibling.dataset.an]).toEqual(['xa-tsep', 'cancel'])
    bin.click()
    expect(on.clear).toHaveBeenCalledTimes(1)
    expect(drawBar({ hadDrawings: false }).bar.querySelector('.gt-bin')).toBeNull()
  })

  it('greys it without the right to edit, and its click does nothing', () => {
    const { bar, on } = drawBar({ hadDrawings: true, canEdit: false })
    const bin = bar.querySelector('.gt-bin')
    expect([bin.getAttribute('aria-disabled'), bin.dataset.tip]).toEqual(['true', NO_EDIT_RIGHTS])
    bin.click()
    expect(on.clear).not.toHaveBeenCalled()
  })

  // Card 01b (2A): the More menu's Discard and Clear rows follow the same right; Undo and Redo do not.
  it('locks More\'s Discard and Clear without the right to edit, greyed with the reason, and their clicks do nothing', () => {
    const rows = moreRows({ sessionCount: 2, pinCount: 3, compact: true, canUndo: true, canRedo: true, canEdit: false })
    expect(rows.map((row) => [row.key, row.disabled, Boolean(row.locked)])).toEqual([['undo', false, false], ['redo', false, false], ['discard', false, true], ['clear', false, true]])
    expect(moreRows({ sessionCount: 2, pinCount: 3 }).every((row) => !row.locked && !row.tip)).toBe(true)
    const { bar, on } = drawBar({ sessionCount: 2, pinCount: 3, hadDrawings: true, canEdit: false }, { menu: 'more' })
    for (const key of ['discard', 'clear']) {
      const row = bar.querySelector(`.xa-pop [data-an="${key}"]`)
      expect([row.getAttribute('aria-disabled'), row.dataset.tip, row.disabled]).toEqual(['true', NO_EDIT_RIGHTS, false])
      row.click()
    }
    expect([on.discard.mock.calls.length, on.clear.mock.calls.length]).toEqual([0, 0])
    // With the right they run.
    const shown = drawBar({ sessionCount: 2, pinCount: 3 }, { menu: 'more' })
    expect(shown.bar.querySelector('.xa-pop [data-an="discard"]').hasAttribute('aria-disabled')).toBe(false)
    shown.bar.querySelector('.xa-pop [data-an="discard"]').click()
    shown.bar.querySelector('.xa-pop [data-an="clear"]').click()
    expect([shown.on.discard.mock.calls.length, shown.on.clear.mock.calls.length]).toEqual([1, 1])
  })
})

describe('the mounted viewer (main.js wiring)', () => {
  let mounted = null
  afterEach(async () => {
    if (mounted) await settle(60)
    mounted?.unmount()
    mounted = null
  })

  async function loadBox({ canEdit = true, services = createServiceSpies({ host: { canEdit: vi.fn(() => canEdit) } }) } = {}) {
    mounted = mountViewer({ services })
    await mounted.viewer.ready
    await mounted.viewer.load(loadRequest())
    await until(() => modelState(mounted.events) === 'ready', { what: 'the box' })
    await settle(120)
    return mounted
  }
  const $ = (selector) => mounted.root.querySelector(selector)
  const click = (selector) => { const element = $(selector); expect(element, selector).not.toBeNull(); element.click() }
  const notices = () => { const list = []; mounted.viewer.on('notice', (event) => list.push(event.text)); return list }

  it('Edit opens the bar with the bin; Escape on an unchanged edit asks nothing; a change asks', async () => {
    const { viewer, services } = await loadBox()
    viewer.commands.annotations.replace([datumView('datum-a')])
    const dirty = []
    viewer.on('dirty', (event) => dirty.push(event.kind))
    click('[data-annotation-act="edit"][data-annotation-id="datum-a"]')
    expect(viewer.test.gdt.draft).toMatchObject({ mode: 'edit', editId: 'datum-a' })
    expect($('#gdt-bars .gt-bin[data-gt="delete"]')).not.toBeNull()
    expect(dirty.at(-1) ?? null).toBe(null)
    pressKey('Escape')
    await settle(20)
    expect(viewer.test.gdt.draft).toBe(null)
    expect(services.host.askDiscard).not.toHaveBeenCalled()
    // A change makes it unsaved work: the host's dirty flag follows at once, and Escape asks.
    click('[data-annotation-act="edit"][data-annotation-id="datum-a"]')
    click('#gdt-bars [data-gt="menu"][data-m="datum-end"]')
    click('#gdt-bars [data-gt="datum-end"][data-v="dot"]')
    expect(dirty.at(-1)).toBe('gdt')
    pressKey('Escape')
    await settle(20)
    expect(services.host.askDiscard).toHaveBeenCalledWith('gdt')
  })

  it('the list\'s Delete and the bar\'s bin remove the callout (one host removal each)', async () => {
    const { viewer, services } = await loadBox()
    viewer.commands.annotations.replace([datumView('datum-a'), datumView('datum-b', 'B')])
    click('[data-annotation-act="delete"][data-annotation-id="datum-a"]')
    await settle(20)
    expect(viewer.test.gdt.items.map((item) => item.id)).toEqual(['datum-b'])
    click('[data-annotation-act="edit"][data-annotation-id="datum-b"]')
    click('#gdt-bars [data-gt="delete"]')
    await settle(20)
    expect(viewer.test.gdt.items).toEqual([])
    expect(viewer.test.gdt.draft).toBe(null)
    expect(services.annotations.remove.mock.calls.map(([id]) => id)).toEqual(['datum-a', 'datum-b'])
    // Undo brings the last one back.
    viewer.test.runAction('undo')
    expect(viewer.test.gdt.items.map((item) => item.id)).toEqual(['datum-b'])
  })

  it('only the Delete key removes a saved frame from its emptied Tolerance field, not from a filled one', async () => {
    const { viewer } = await loadBox()
    viewer.commands.annotations.replace([frameView('frame-1')])
    click('[data-annotation-act="edit"][data-annotation-id="frame-1"]')
    const field = $('#gdt-bars [data-focus="val-0"]')
    field.focus()
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }))
    expect(viewer.test.gdt.items).toHaveLength(1)
    field.value = ''
    field.dispatchEvent(new Event('input', { bubbles: true }))
    // Card 01c (KYU-275): Backspace in the emptied field only edits text, never deletes.
    const backspace = new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true })
    field.dispatchEvent(backspace)
    await settle(20)
    expect(backspace.defaultPrevented).toBe(false)
    expect(viewer.test.gdt.items).toHaveLength(1)
    expect(viewer.test.gdt.draft).toMatchObject({ mode: 'edit', editId: 'frame-1' })
    // Card 01b: a held key's repeat (Delete held) never deletes; a fresh press does.
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', repeat: true, bubbles: true, cancelable: true }))
    await settle(20)
    expect(viewer.test.gdt.items).toHaveLength(1)
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }))
    await settle(20)
    expect(viewer.test.gdt.items).toEqual([])
  })

  // Card 01b: editChanged (done()'s compare) for each placeable type: an unchanged edit is no unsaved work and Escape asks
  // nothing; a change in its main field is, and asks; typed back to what was saved, it is clean again.
  const EDITED = [
    ['gdt', frameView('frame-1'), '[data-focus="val-0"]', '0.2'],
    ['finish', datumView('finish-1', 'A', { type: 'finish', datum: null, finish: { ...newContent('finish'), lines: [{ param: 'Ra', value: '1.6' }] } }), '[data-focus="fin-value-0"]', '3.2'],
    ['weld', datumView('weld-1', 'A', { type: 'weld', datum: null, weld: newContent('weld') }), '.gt-wf-in:not([disabled])', '6'],
    ['text', datumView('text-1', 'A', { type: 'text', datum: null, text: { ...newContent('text'), text: 'Deburr' } }), '[data-focus="text"]', 'Deburr all'],
  ]
  for (const [type, record, selector, value] of EDITED) {
    it(`an edit of a saved ${type} callout asks only when it changed something`, async () => {
      const { viewer, services } = await loadBox()
      viewer.commands.annotations.replace([record])
      const dirty = []
      viewer.on('dirty', (event) => dirty.push(event.kind))
      click(`[data-annotation-act="edit"][data-annotation-id="${record.id}"]`)
      expect(viewer.test.gdt.draft).toMatchObject({ mode: 'edit', editId: record.id })
      expect(dirty.at(-1) ?? null).toBe(null)
      const type = (text) => { const field = $(`#gdt-bars ${selector}`); expect(field, selector).not.toBeNull(); field.value = text; field.dispatchEvent(new Event('input', { bubbles: true })) }
      const saved = $(`#gdt-bars ${selector}`).value
      type(value)
      expect(dirty.at(-1)).toBe('gdt')
      type(saved)
      expect(dirty.at(-1)).toBe(null)
      pressKey('Escape')
      await settle(20)
      expect(viewer.test.gdt.draft).toBe(null)
      expect(services.host.askDiscard).not.toHaveBeenCalled()
      click(`[data-annotation-act="edit"][data-annotation-id="${record.id}"]`)
      type(value)
      pressKey('Escape')
      await settle(20)
      expect(services.host.askDiscard).toHaveBeenCalledWith('gdt')
    })
  }

  it('a refused delete reads "Could not delete the GD&T" and the callout comes back', async () => {
    const services = createServiceSpies({ annotations: { remove: vi.fn(async () => { throw new Error('Forbidden') }) } })
    const { viewer } = await loadBox({ services })
    viewer.commands.annotations.replace([datumView('datum-a')])
    const lines = notices()
    click('[data-annotation-act="delete"][data-annotation-id="datum-a"]')
    await until(() => lines.some((line) => line.startsWith('Could not')), { what: 'the red line' })
    expect(lines).toContain('Could not delete the GD&T: Forbidden')
    await until(() => viewer.test.gdt.items.length === 1, { what: 'the callout back' })
  })

  it('without the right to edit: greyed tiles and bin, clicks and the Delete key do nothing', async () => {
    const { viewer, services } = await loadBox({ canEdit: false })
    viewer.commands.annotations.replace([frameView('frame-1')])
    for (const act of mounted.root.querySelectorAll('#annotations-list .gt-lact')) expect([act.getAttribute('aria-disabled'), act.dataset.tip]).toEqual(['true', NO_EDIT_RIGHTS])
    click('[data-annotation-act="delete"][data-annotation-id="frame-1"]')
    click('[data-annotation-act="edit"][data-annotation-id="frame-1"]')
    expect(viewer.test.gdt.draft).toBe(null)
    // The row still lights the callout; the Delete key on it does nothing.
    click('[data-annotation-row="frame-1"]')
    expect(viewer.test.gdt.litId).toBe('frame-1')
    pressKey('Delete')
    expect(viewer.test.gdt.items).toHaveLength(1)
    await settle(20)
    expect(services.annotations.remove).not.toHaveBeenCalled()
  })

  it('the Drawings group: a tile per pin with drawings, Delete clears them in one Undo step', async () => {
    const { viewer, services } = await loadBox()
    viewer.commands.pins.replace([pinView('issue-1', { title: 'Something', drawings: { v: 1, strokes: [strokeOf('s1'), strokeOf('s2')] } }), pinView('issue-2')])
    await settle(20)
    const heading = [...mounted.root.querySelectorAll('#annotations-list .gt-lgh')].map((node) => node.textContent)
    expect(heading.at(-1)).toBe('Drawings1')
    expect($('[data-annotation-row="pin:issue-1"] .gt-ls').textContent).toBe('2 drawings · Test Person')
    expect($('[data-annotation-row="pin:issue-2"]')).toBeNull()
    const lines = notices()
    click('[data-annotation-act="delete"][data-annotation-id="pin:issue-1"]')
    expect(viewer.test.pins.find((pin) => pin.id === 'issue-1').drawings.strokes).toEqual([])
    expect(lines).toContain('Drawings deleted.')
    expect($('[data-annotation-row="pin:issue-1"]')).toBeNull()
    // Card 01b: the clear saves once, and Undo saves the strokes back (a new save, after the clear's).
    await settle(20)
    const cleared = services.pins.saveDrawings.mock.calls.length
    expect(cleared).toBeGreaterThan(0)
    viewer.test.runAction('undo')
    expect(viewer.test.pins.find((pin) => pin.id === 'issue-1').drawings.strokes.map((stroke) => stroke.id)).toEqual(['s1', 's2'])
    await settle(20)
    expect(services.pins.saveDrawings.mock.calls.length).toBeGreaterThan(cleared)
    expect(services.pins.saveDrawings.mock.calls.at(-1)[0]).toBe('issue-1')
  })

  it('the Drawings tile\'s Edit arms Annotate first, then opens the pin (the session starts as it lands)', async () => {
    const { viewer } = await loadBox()
    viewer.commands.pins.replace([pinView('issue-1', { title: 'Something', drawings: { v: 1, strokes: [strokeOf('s1')] } })])
    await settle(20)
    // The stand-in's edges are plain line segments; the open session's layer builds fat-line geometry from them.
    THREE.BufferGeometry.prototype.setPositions = function setPositions(positions) { this.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3)) }
    onTestFinished(() => { delete THREE.BufferGeometry.prototype.setPositions })
    const host = $('#viewer')
    const order = []
    host.addEventListener('lab:annotatearmed', (event) => order.push(['annotatearmed', event.detail.pin]))
    host.addEventListener('lab:pinopen', (event) => order.push(['pinopen', event.detail.id]))
    click('[data-annotation-act="edit"][data-annotation-id="pin:issue-1"]')
    // Armed with no pin open, then the pin opens (never armed after opening).
    expect(order).toEqual([['annotatearmed', null], ['pinopen', 'issue-1']])
    expect(viewer.test.annotate.armed).toBe(true)
    expect(viewer.test.openPinId).toBe('issue-1')
  })

  it('without the right to edit, the Drawings tile\'s Edit and Delete do nothing', async () => {
    const { viewer, services } = await loadBox({ canEdit: false })
    viewer.commands.pins.replace([pinView('issue-1', { title: 'Something', drawings: { v: 1, strokes: [strokeOf('s1')] } })])
    await settle(20)
    click('[data-annotation-act="edit"][data-annotation-id="pin:issue-1"]')
    click('[data-annotation-act="delete"][data-annotation-id="pin:issue-1"]')
    await settle(20)
    expect(viewer.test.annotate.armed).toBe(false)
    expect(viewer.test.pins.find((pin) => pin.id === 'issue-1').drawings.strokes).toHaveLength(1)
    expect(services.pins.saveDrawings).not.toHaveBeenCalled()
  })

})
