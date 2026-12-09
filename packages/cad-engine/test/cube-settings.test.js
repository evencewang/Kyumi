// view-cube-axes G5b (tasks 5b.1 to 5b.3; design.md 3, Menu; spec view-cube "The cube's area", "Cube Settings", "Size"):
// Cube Settings opens from a right-click release in the cube's box, a Mac Ctrl+click, a touch long-press and the menu key
// while the pointer rests over the box; its rows per state (an editor, a view-only person, an orientation that failed to
// load); the Size text with its "fits at" case; the switches, Size and Projection apply; Escape gives focus back.
import { afterEach, describe, expect, it, vi } from 'vitest'

import { CUBE_MENU_REASONS, cubeAxisList, cubeMenuItems, cubeSizeText, isBlockRow, isSwitchRow } from '../src/context-menus.js'
import { createViewCube } from '../src/view-cube.js'
import { settle } from './support/indexing.js'
import { modelState, mountViewer, until } from './support/mount.js'
import { createServiceSpies, loadRequest } from './support/services.js'

vi.mock('three-cad-viewer', () => import('./support/three-cad-viewer-stand-in.js'))

// A row as the menu lists it: its kind and the facts that state changes.
const rowsOf = (items) => items.map((item) => {
  if (item.separator) return '|'
  if (item.header) return `# ${item.label}`
  if (isSwitchRow(item)) return `${item.label} [${item.segments.map((s) => s.label).join(' / ')}] ${item.selected}`
  if (isBlockRow(item)) return `${item.label} ${item.text(item.value)}`
  return [item.label, item.valueText, item.shortcut, item.checked === undefined ? null : item.checked ? 'On' : 'off',
    item.enabled === false ? `greyed${item.reason ? `: ${item.reason}` : ''}` : null].filter(Boolean).join(' · ')
})

describe('the rows per state (5b.2)', () => {
  it('an editor at the default: Up axis and Front with their values and lists, Reset greyed with no reason', () => {
    expect(rowsOf(cubeMenuItems({ orientation: { up: '+Z', front: '-Y' }, editable: true }))).toEqual([
      '# Cube Settings',
      'Default view · Shift+7',
      'Fit all · F',
      '|',
      'Up axis · +Z',
      'Front · −Y',
      'Reset up and front · greyed',
      '|',
      'Navigation arrows · On',
      'X, Y, Z arrows · On',
      'Size 100%',
      '|',
      'Projection [Ortho / Persp.] ortho',
    ])
    const items = cubeMenuItems({ editable: true })
    expect(items.find((item) => item.id === 'cube-up')).toMatchObject({ submenu: true, glyph: 'upAxis', enabled: true })
    expect(items.find((item) => item.id === 'cube-front')).toMatchObject({ submenu: true, glyph: 'viewFront' })
    expect(items.find((item) => item.id === 'cube-reset-orientation').reason).toBeUndefined()
  })

  it('checkpoint 4 fix 5: the phone sheet has no Navigation arrows row (a phone draws none); the setting is untouched', () => {
    const rows = rowsOf(cubeMenuItems({ editable: true, arrows: false, phone: true }))
    expect(rows.some((row) => row.startsWith('Navigation arrows'))).toBe(false)
    expect(rows).toContain('X, Y, Z arrows · On')
    expect(rows).toContain('Size 100%')
  })

  it('an editor off the default: Reset up and front can run; the switches read the person\'s settings', () => {
    const rows = rowsOf(cubeMenuItems({ orientation: { up: '+Y', front: '+Z' }, editable: true, arrows: false, axes: true, size: 1, cap: 1.45, ortho: false }))
    expect(rows).toContain('Up axis · +Y')
    expect(rows).toContain('Front · +Z')
    expect(rows).toContain('Reset up and front')
    expect(rows).toContain('Navigation arrows · off')
    expect(rows).toContain('Size 150% (fits at 145%)')
    expect(rows.at(-1)).toBe('Projection [Ortho / Persp.] persp')
  })

  it('a view-only person: Up axis, Front and Reset up and front greyed with the reason (302-menu-view-only)', () => {
    const rows = rowsOf(cubeMenuItems({ orientation: { up: '+Y', front: '+Z' }, editable: false, reason: CUBE_MENU_REASONS.viewOnly }))
    expect(rows.slice(4, 7)).toEqual([
      'Up axis · +Y · greyed: Only people who can edit this file',
      'Front · +Z · greyed: Only people who can edit this file',
      'Reset up and front · greyed: Only people who can edit this file',
    ])
    // The rest stays the person's own.
    expect(rows.slice(8, 11)).toEqual(['Navigation arrows · On', 'X, Y, Z arrows · On', 'Size 100%'])
  })

  it('an orientation that failed to load: Up axis and Front greyed with "Couldn\'t load the orientation", Reset greyed with no reason', () => {
    const rows = rowsOf(cubeMenuItems({ editable: false, reason: CUBE_MENU_REASONS.unknown }))
    expect(rows.slice(4, 7)).toEqual([
      'Up axis · +Z · greyed: Couldn\'t load the orientation',
      'Front · −Y · greyed: Couldn\'t load the orientation',
      'Reset up and front · greyed',
    ])
    // Review fix 12: also off the default (a failed read always shows the default today; the rule does not lean on it).
    const off = rowsOf(cubeMenuItems({ orientation: { up: '+Y', front: '+Z' }, editable: false, reason: CUBE_MENU_REASONS.unknown }))
    expect(off[6]).toBe('Reset up and front · greyed')
  })

  it('no model shown: Default view, Fit all and Projection are greyed', () => {
    const items = cubeMenuItems({ editable: true, canFit: false })
    expect(items.filter((item) => item.enabled === false).map((item) => item.id)).toEqual(['view-default', 'fit-all', 'cube-reset-orientation', 'cube-projection'])
  })

  it('the Up list has all six axes, Front\'s the four square to Up; dots, "(default)" and the check', () => {
    const up = cubeAxisList('up', { up: '+Y', front: '+Z' })
    expect(up).toMatchObject({ label: 'Up axis', heading: 'Up axis' })
    expect(up.items.map((row) => [row.label, row.glyph, row.checked])).toEqual([
      ['+X', 'axisX', false], ['−X', 'axisX', false], ['+Y', 'axisY', true], ['−Y', 'axisY', false],
      ['+Z (default)', 'axisZ', false], ['−Z', 'axisZ', false]])
    const front = cubeAxisList('front', { up: '+Y', front: '-X' })
    expect(front.heading).toBe('Front')
    expect(front.items.map((row) => [row.value, row.label, row.checked])).toEqual([
      ['+X', '+X', false], ['-X', '−X', true], ['+Z', '+Z (default)', false], ['-Z', '−Z', false]])
    expect(front.items.every((row) => row.radio && row.id === 'cube-front-axis')).toBe(true)
  })
})

describe('the Size text (5b.2)', () => {
  it('50% at the left end, 100% in the middle, 150% at the right end, even steps per half', () => {
    expect(cubeSizeText(-1)).toBe('50%')
    expect(cubeSizeText(-0.5)).toBe('75%')
    expect(cubeSizeText(0)).toBe('100%')
    expect(cubeSizeText(0.5)).toBe('125%')
    expect(cubeSizeText(1)).toBe('150%')
  })
  it('reads "150% (fits at 145%)" when the cap stops the cube growing; nothing extra under the cap', () => {
    expect(cubeSizeText(1, 1.45)).toBe('150% (fits at 145%)')
    expect(cubeSizeText(0.4, 1.1)).toBe('120% (fits at 110%)')
    expect(cubeSizeText(0, 1.45)).toBe('100%')
    expect(cubeSizeText(1, 1.5)).toBe('150%')
    expect(cubeSizeText(1, Infinity)).toBe('150%')
  })
})

// The cube alone, for the menu key's rule.
let hosts = []
afterEach(() => { for (const host of hosts) host.remove(); hosts = [] })
function bareCube() {
  const host = document.createElement('div')
  document.body.append(host)
  hosts.push(host)
  const menus = []
  const cube = createViewCube({ host, doc: document, camera: { ready: () => false }, onMenu: (m) => menus.push(m) })
  return { cube, menus, root: host.querySelector('.vc') }
}
const pointer = (type, init = {}) => new PointerEvent(type, { bubbles: type !== 'pointerenter' && type !== 'pointerleave', cancelable: true, pointerId: 1, pointerType: 'mouse', button: 0, buttons: 0, ...init })

describe('the menu key rule (5b.1, 5b.3)', () => {
  it('has a point only while a mouse or pen pointer rests over the box', () => {
    const { cube, root } = bareCube()
    expect(cube.menuKeyPoint()).toBeNull()
    root.dispatchEvent(pointer('pointerenter', { clientX: 20, clientY: 30 }))
    expect(cube.menuKeyPoint()).toEqual({ x: 20, y: 30 })
    root.dispatchEvent(pointer('pointermove', { clientX: 40, clientY: 50 }))
    expect(cube.menuKeyPoint()).toEqual({ x: 40, y: 50 })
    root.dispatchEvent(pointer('pointerleave', { clientX: 400, clientY: 50 }))
    expect(cube.menuKeyPoint()).toBeNull()
    // A touch never rests.
    root.dispatchEvent(pointer('pointermove', { clientX: 40, clientY: 50, pointerType: 'touch' }))
    expect(cube.menuKeyPoint()).toBeNull()
    root.dispatchEvent(pointer('pointermove', { clientX: 40, clientY: 50, pointerType: 'pen' }))
    expect(cube.menuKeyPoint()).toEqual({ x: 40, y: 50 })
    window.dispatchEvent(new Event('blur'))
    expect(cube.menuKeyPoint()).toBeNull()
  })

  it('a right-click release carries the element focused before the press', () => {
    const { root, menus } = bareCube()
    const field = document.createElement('button')
    document.body.append(field)
    field.focus()
    root.dispatchEvent(pointer('pointerdown', { button: 2, buttons: 2, clientX: 5, clientY: 6 }))
    document.body.focus()
    window.dispatchEvent(pointer('pointerup', { button: 2, clientX: 7, clientY: 8 }))
    expect(menus).toEqual([{ x: 7, y: 8, how: 'right-click', focus: field }])
    field.remove()
  })
})

describe('Cube Settings in the viewer (5b.1, 5b.2)', () => {
  let mounted = null
  afterEach(async () => {
    if (mounted) await settle(60)
    mounted?.unmount()
    mounted = null
  })
  async function loadBox({ services = createServiceSpies(), request = {} } = {}) {
    mounted = mountViewer({ services })
    await mounted.viewer.ready
    await mounted.viewer.load(loadRequest(request))
    await until(() => modelState(mounted.events) === 'ready', { what: 'the box' })
    await settle(120)
    mounted.viewer.test.setSetting('smoothCamera', false)
    return mounted
  }
  const $ = (selector) => mounted.root.querySelector(selector)
  const menu = () => $('#selection-context-menu')
  const rightClick = (x = 30, y = 40) => {
    const cube = $('#cube .vc')
    cube.querySelector('.vc-face').dispatchEvent(pointer('pointerdown', { button: 2, buttons: 2, clientX: x, clientY: y }))
    window.dispatchEvent(pointer('pointerup', { button: 2, clientX: x, clientY: y }))
  }
  const labels = () => [...menu().querySelectorAll('.context-header, .context-label, .context-block-label')].map((el) => el.textContent)
  const row = (id) => menu().querySelector(`[data-action="${id}"]`)
  const menuKey = (target = mounted.viewer.test.viewer.getCanvas()) => {
    const event = new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true, cancelable: true })
    target.dispatchEvent(event)
    return event
  }

  it('opens on a right-click release in the box with the spec\'s rows; Escape closes it and gives focus back', async () => {
    await loadBox()
    const before = document.createElement('button')
    mounted.root.append(before)
    before.focus()
    rightClick()
    expect(menu().hidden).toBe(false)
    expect(labels()).toEqual(['Cube Settings', 'Default view', 'Fit all', 'Up axis', 'Front', 'Reset up and front', 'Navigation arrows',
      'X, Y, Z arrows', 'Size', 'Projection'])
    expect(row('cube-up').querySelector('.row-value').textContent).toBe('+Z')
    expect(row('cube-up').getAttribute('aria-label')).toBe('Up axis, plus Z')
    expect(row('cube-front').querySelector('.row-value').textContent).toBe('−Y')
    expect(row('cube-reset-orientation').getAttribute('aria-disabled')).toBe('true')
    expect(menu().querySelector('.context-block-value').textContent).toBe('100%')
    expect(menu().querySelector('[data-action="cube-projection"] [aria-checked="true"]').textContent).toBe('Ortho')
    // No messages ("squared up", "Already looking at it") and the cube stays out of the tab order.
    expect($('#cube .vc').getAttribute('aria-hidden')).toBe('true')
    menu().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    expect(menu().hidden).toBe(true)
    expect(document.activeElement).toBe(before)
    expect(mounted.errors).toEqual([])
  })

  it('the menu key opens Cube Settings only while the pointer rests over the box; elsewhere the stage\'s menu', async () => {
    await loadBox()
    const cube = $('#cube .vc')
    cube.dispatchEvent(pointer('pointerenter', { clientX: 25, clientY: 35 }))
    expect(menuKey().defaultPrevented).toBe(true)
    expect(labels()[0]).toBe('Cube Settings')
    expect(menu().style.left).toBe('25px')
    menu().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    cube.dispatchEvent(pointer('pointerleave', { clientX: 500, clientY: 500 }))
    menuKey()
    expect(menu().hidden).toBe(false)
    expect(labels()).not.toContain('Cube Settings')
    expect(labels()).toContain('Fit all')
    expect(mounted.errors).toEqual([])
  })

  it('Up axis\'s list picks an Up with its default Front; the toggles and Projection apply', async () => {
    await loadBox()
    const { viewer } = mounted
    rightClick()
    row('cube-up').dispatchEvent(new MouseEvent('mouseenter'))
    const sub = $('#selection-context-submenu')
    expect(sub.hidden).toBe(false)
    expect([...sub.querySelectorAll('.context-header, .context-label')].map((el) => el.textContent)).toEqual(['Up axis', '+X', '−X', '+Y', '−Y', '+Z (default)', '−Z'])
    sub.querySelectorAll('button')[2].click() // +Y
    expect(viewer.commands.orientation.get()).toMatchObject({ up: '+Y', front: '+Z' })
    expect(menu().hidden).toBe(true)
    // Front's list follows the new Up; Reset up and front can run now.
    rightClick()
    row('cube-front').dispatchEvent(new MouseEvent('mouseenter'))
    expect([...$('#selection-context-submenu').querySelectorAll('[role="menuitemradio"]')].map((el) => el.textContent)).toEqual(['+X', '−X', '+Z (default)', '−Z'])
    row('cube-reset-orientation').dispatchEvent(new MouseEvent('mouseenter'))
    row('cube-reset-orientation').click()
    expect(viewer.commands.orientation.get()).toMatchObject({ up: '+Z', front: '-Y' })
    // Navigation arrows: the person's setting, the arrows go.
    rightClick()
    row('cube-arrows').click()
    expect(viewer.test.settings.cubeArrows).toBe(false)
    expect($('#cube .vc-arrows [data-arrow]')).toBeNull()
    rightClick()
    expect(row('cube-arrows').textContent).not.toContain('On')
    row('cube-axes').click()
    expect(viewer.test.settings.cubeAxes).toBe(false)
    // Projection switches with the menu open.
    rightClick()
    menu().querySelector('[data-action="cube-projection"] [data-value="persp"]').click()
    expect(menu().hidden).toBe(false)
    expect($('#status').textContent).toBe('Perspective projection.')
    expect(mounted.errors).toEqual([])
  })

  it('Size: the slider shows each value at once and saves on release; Reset and a double-click return 100%', async () => {
    await loadBox()
    const { viewer, services } = mounted
    rightClick()
    const range = menu().querySelector('.context-block-range')
    const value = () => menu().querySelector('.context-block-value').textContent
    range.value = '1'
    range.dispatchEvent(new Event('input', { bubbles: true }))
    expect(value()).toBe('150%')
    expect(viewer.test.cube.box).toBe(266)
    expect(viewer.test.settings.cubeSize).toBe(0) // not saved yet
    range.dispatchEvent(new Event('change', { bubbles: true }))
    expect(viewer.test.settings.cubeSize).toBe(1)
    expect(services.settings.patch).toHaveBeenCalledWith(expect.objectContaining({ cubeSize: 1 }))
    const reset = menu().querySelector('.context-block-reset')
    expect(reset.disabled).toBe(false)
    reset.click()
    expect(viewer.test.settings.cubeSize).toBe(0)
    expect(value()).toBe('100%')
    expect(reset.disabled).toBe(true)
    range.value = '-1'
    range.dispatchEvent(new Event('input', { bubbles: true }))
    range.dispatchEvent(new Event('change', { bubbles: true }))
    expect(viewer.test.cube.box).toBe(89)
    range.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    expect(viewer.test.settings.cubeSize).toBe(0)
    expect(viewer.test.cube.box).toBe(177)
    // A value shown but never saved goes back when the menu closes.
    range.value = '0.5'
    range.dispatchEvent(new Event('input', { bubbles: true }))
    expect(viewer.test.cube.box).toBe(221)
    menu().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    expect(viewer.test.cube.box).toBe(177)
    expect(mounted.errors).toEqual([])
  })

  it('greys Up axis and Front with the reason for a view-only person, and with "Couldn\'t load" when the read failed', async () => {
    let writer = false
    const services = createServiceSpies({ host: { canEdit: () => writer } })
    services.orientation = { save: vi.fn(async () => undefined) }
    await loadBox({ services, request: { orientation: { up: '+Y', front: '+Z', canEdit: false } } })
    rightClick()
    for (const id of ['cube-up', 'cube-front', 'cube-reset-orientation']) {
      expect(row(id).getAttribute('aria-disabled')).toBe('true')
      expect(row(id).querySelector('.context-reason').textContent).toBe('Only people who can edit this file')
    }
    // A greyed list never opens.
    row('cube-up').dispatchEvent(new MouseEvent('mouseenter'))
    expect($('#selection-context-submenu')?.hidden ?? true).toBe(true)
    menu().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    // The person may edit the file, but the orientation is unknown (the read failed): the other reason.
    writer = true
    mounted.viewer.commands.orientation.set({ up: '+Z', front: '-Y', canEdit: false })
    rightClick()
    expect(row('cube-up').querySelector('.context-reason').textContent).toBe('Couldn\'t load the orientation')
    expect(row('cube-front').querySelector('.context-reason').textContent).toBe('Couldn\'t load the orientation')
    // Review fix 12: Reset up and front is greyed with no reason then.
    expect(row('cube-reset-orientation').getAttribute('aria-disabled')).toBe('true')
    expect(row('cube-reset-orientation').querySelector('.context-reason')).toBeNull()
    expect(row('cube-reset-orientation').classList.contains('no-reason')).toBe(true)
    // The orientation arrives while the menu is open: its rows draw again.
    mounted.viewer.commands.orientation.set({ up: '-X', front: '+Y', canEdit: true })
    expect(row('cube-up').getAttribute('aria-disabled')).toBe('false')
    expect(row('cube-up').querySelector('.row-value').textContent).toBe('−X')
    expect(row('cube-reset-orientation').getAttribute('aria-disabled')).toBe('false')
    expect(services.orientation.save).not.toHaveBeenCalled()
  })

  it('opens as the bottom sheet on a phone (760 px and under)', async () => {
    const matchMedia = window.matchMedia
    window.matchMedia = (query) => ({ matches: /max-width/.test(query), media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
    try {
      await loadBox()
      rightClick()
      expect(menu().classList.contains('is-sheet')).toBe(true)
      expect(menu().dataset.side).toBe('sheet')
      // Checkpoint 4 fix 5: no Navigation arrows row on the sheet; the person's setting stays as it was.
      expect(row('cube-arrows')).toBeNull()
      expect(row('cube-axes')).not.toBeNull()
      expect(mounted.viewer.test.settings.cubeArrows).toBe(true)
    } finally {
      window.matchMedia = matchMedia
    }
  })
})
