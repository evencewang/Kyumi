// view-cube-axes G5a (tasks 5a.1, 5a.2; design.md 3, Menu): the context menu's new row kinds for Cube Settings. A value
// before the submenu chevron, the switch row, the block row (the Size block), the axis-dot glyphs, the spoken names
// ("minus Y") and the phone bottom sheet. Placement and focus stay the viewer's.
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createContextMenu, sheetPlacement, spokenAxis } from '../src/context-menu.js'
import { BLOCK_ROW, SWITCH_ROW, isBlockRow, isSwitchRow } from '../src/context-menus.js'
import { glyph } from '../src/row-glyphs.js'

const menus = []
afterEach(() => {
  for (const menu of menus.splice(0)) menu.close({ focus: false })
  document.body.replaceChildren()
  vi.useRealTimers()
})

function mount(options = {}) {
  const host = document.createElement('div')
  host.className = 'selection-context-menu panel menu'
  host.setAttribute('role', 'menu')
  host.hidden = true
  document.body.append(host)
  const actions = []
  const ranges = []
  const menu = createContextMenu({
    host,
    onAction: (item, modifiers) => actions.push({ item, modifiers }),
    onRange: (event) => ranges.push({ phase: event.phase, id: event.item.id, value: event.value }),
    ...options,
  })
  menus.push(menu)
  return { host, menu, actions, ranges }
}

const REASON = 'Only people who can edit this file'
const pct = (v) => `${Math.round((1 + 0.5 * v) * 100)}%`
const sizeRow = (extra = {}) => ({ row: BLOCK_ROW, id: 'cube-size', label: 'Size', glyph: 'cubeSize', value: 0, min: -1, max: 1, step: 0.05,
  resetValue: 0, text: pct, note: (v) => (v > 0.9 ? 'fits at 145%' : ''), rangeLabel: 'Cube size', ...extra })
const projectionRow = (extra = {}) => ({ row: SWITCH_ROW, id: 'cube-projection', label: 'Projection', glyph: 'ortho',
  segments: [{ value: 'ortho', label: 'Ortho' }, { value: 'persp', label: 'Persp.' }], selected: 'ortho', ...extra })
// A Cube Settings-like menu (the spec's rows; G5b builds the real one).
const cubeItems = ({ canEdit = true } = {}) => [
  { header: true, label: 'Cube Settings' },
  { id: 'view-default', label: 'Default view', shortcut: 'Shift+7', enabled: true },
  { id: 'fit-all', label: 'Fit all', shortcut: 'F', enabled: true },
  { separator: true },
  { id: 'cube-up', label: 'Up axis', glyph: 'upAxis', valueText: '+Z', submenu: true, enabled: canEdit, ...(canEdit ? {} : { reason: REASON }) },
  { id: 'cube-front', label: 'Front', glyph: 'viewFront', valueText: '−Y', submenu: true, enabled: canEdit, ...(canEdit ? {} : { reason: REASON }) },
  { id: 'cube-reset', label: 'Reset up and front', glyph: 'resetView', enabled: false },
  { separator: true },
  { id: 'cube-arrows', label: 'Navigation arrows', glyph: 'navArrows', checked: true, enabled: true },
  { id: 'cube-axes', label: 'X, Y, Z arrows', glyph: 'iso', checked: true, enabled: true },
  sizeRow(),
  { separator: true },
  projectionRow(),
]
const keyOn = (target, key, init = {}) => target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }))

describe('the kinds (types)', () => {
  it('are known by their kind only', () => {
    expect(isSwitchRow(projectionRow())).toBe(true)
    expect(isBlockRow(sizeRow())).toBe(true)
    expect(isSwitchRow({ id: 'x', segments: [] })).toBe(false)
    expect(isBlockRow({ id: 'x', value: 3 })).toBe(false)
  })
})

describe('spoken axes', () => {
  it('says the sign of an axis in words', () => {
    expect(spokenAxis('−Y')).toBe('minus Y')
    expect(spokenAxis('-X')).toBe('minus X')
    expect(spokenAxis('+Z')).toBe('plus Z')
    expect(spokenAxis('+Z (default)')).toBe('plus Z (default)')
    expect(spokenAxis('Up axis')).toBe('Up axis')
    expect(spokenAxis('X, Y, Z arrows')).toBe('X, Y, Z arrows')
    expect(spokenAxis('M-X bracket')).toBe('M-X bracket')
  })
})

describe('the glyphs', () => {
  it('draws Navigation arrows, Up axis, Size and Front, and the three axis dots in their colours', () => {
    for (const name of ['navArrows', 'upAxis', 'cubeSize', 'viewFront']) expect(glyph(name)).toMatch(/^<svg class="ic"/)
    expect(glyph('axisX')).toContain('style="color: var(--x-axis-x)"')
    expect(glyph('axisY')).toContain('style="color: var(--x-axis-y)"')
    expect(glyph('axisZ')).toContain('style="color: var(--x-axis-z)"')
    expect(glyph('upAxis')).not.toContain('style=')
  })
})

describe('a value before the chevron', () => {
  it('shows the value, then the chevron, and is named with the axis said aloud', () => {
    const { host, menu } = mount()
    menu.show(cubeItems(), { x: 10, y: 10 })
    const up = host.querySelector('[data-action="cube-up"]')
    const parts = [...up.children].map((child) => child.className)
    expect(parts).toEqual(['row-glyph', 'row-label context-label', 'row-meta row-value', 'disclosure in-slot'])
    expect(up.querySelector('.row-value').textContent).toBe('+Z')
    expect(up.getAttribute('aria-label')).toBe('Up axis, plus Z')
    expect(up.getAttribute('aria-haspopup')).toBe('menu')
    expect(host.querySelector('[data-action="cube-front"]').getAttribute('aria-label')).toBe('Front, minus Y')
  })

  it('keeps the value, the chevron and the reason when greyed, the reason in its name', () => {
    const { host, menu } = mount()
    menu.show(cubeItems({ canEdit: false }), { x: 10, y: 10 })
    const front = host.querySelector('[data-action="cube-front"]')
    expect(front.classList.contains('is-disabled')).toBe(true)
    expect(front.querySelector('.context-reason').textContent).toBe(REASON)
    expect(front.querySelector('.row-value').textContent).toBe('−Y')
    expect(front.querySelector('.disclosure')).not.toBeNull()
    expect(front.getAttribute('aria-label')).toBe(`Front, minus Y, ${REASON}`)
  })

  it('opens its submenu at once on hover, with axis-dot rows named aloud', () => {
    const onSubmenu = vi.fn(() => ({ label: 'Up axis', heading: 'Up axis', items: ['+X', '−X', '+Y', '−Y', '+Z', '−Z'].map((axis) => ({
      id: 'cube-up-pick', value: axis, label: axis === '+Z' ? '+Z (default)' : axis, glyph: `axis${axis[1]}`, radio: true, checked: axis === '+Z', enabled: true })) }))
    const { host, menu, actions } = mount({ onSubmenu })
    menu.show(cubeItems(), { x: 10, y: 10 })
    host.querySelector('[data-action="cube-up"]').dispatchEvent(new MouseEvent('mouseenter'))
    expect(menu.submenuOpen).toBe(true)
    const rows = [...menu.submenu.querySelectorAll('button')]
    expect(rows.map((row) => row.getAttribute('aria-label'))).toEqual(['plus X', 'minus X', 'plus Y', 'minus Y', 'plus Z (default)', 'minus Z'])
    expect(rows[1].querySelector('.row-glyph svg').getAttribute('style')).toBe('color: var(--x-axis-x)')
    expect(rows[4].getAttribute('aria-checked')).toBe('true')
    rows[3].click()
    expect(actions.at(-1).item.value).toBe('−Y')
    expect(menu.open).toBe(false)
  })

  it('a row with no value or axis keeps no aria-label of its own', () => {
    const { host, menu } = mount()
    menu.show(cubeItems(), { x: 10, y: 10 })
    expect(host.querySelector('[data-action="cube-arrows"]').hasAttribute('aria-label')).toBe(false)
    expect(host.querySelector('[data-action="cube-arrows"] .row-meta').textContent).toBe('On')
  })
})

describe('the switch row', () => {
  it('draws the glyph, the label and the segmented control, the chosen segment raised', () => {
    const { host, menu } = mount()
    menu.show(cubeItems(), { x: 10, y: 10 })
    const row = host.querySelector('.context-switch')
    expect(row.getAttribute('role')).toBe('group')
    expect(row.getAttribute('aria-label')).toBe('Projection')
    expect(row.querySelector('.row-label').textContent).toBe('Projection')
    const segments = [...row.querySelectorAll('.segmented .tab.is-sm')]
    expect(segments.map((s) => [s.textContent, s.getAttribute('role'), s.getAttribute('aria-checked'), s.classList.contains('s-active')]))
      .toEqual([['Ortho', 'menuitemradio', 'true', true], ['Persp.', 'menuitemradio', 'false', false]])
  })

  it('runs the chosen value and stays open; the chosen one again does nothing', () => {
    const { host, menu, actions } = mount()
    menu.show(cubeItems(), { x: 10, y: 10 })
    const [ortho, persp] = host.querySelectorAll('.context-segment')
    ortho.click()
    expect(actions).toHaveLength(0)
    persp.click()
    expect(menu.open).toBe(true)
    expect(actions).toHaveLength(1)
    expect(actions[0].item.id).toBe('cube-projection')
    expect(actions[0].item.value).toBe('persp')
    expect(persp.getAttribute('aria-checked')).toBe('true')
    expect(ortho.classList.contains('s-active')).toBe(false)
  })

  it('Left and Right move between segments, Enter chooses, Up and Down go on row to row', () => {
    const { host, menu, actions } = mount()
    menu.show(cubeItems(), { x: 10, y: 10 })
    const [ortho, persp] = host.querySelectorAll('.context-segment')
    ortho.focus()
    keyOn(ortho, 'ArrowRight')
    expect(document.activeElement).toBe(persp)
    keyOn(persp, 'Enter')
    expect(actions.at(-1).item.value).toBe('persp')
    keyOn(persp, 'ArrowLeft')
    expect(document.activeElement).toBe(ortho)
    keyOn(ortho, 'ArrowUp')
    expect(document.activeElement.classList.contains('context-block-range')).toBe(true)
  })

  it('greyed, it runs nothing', () => {
    const { host, menu, actions } = mount()
    menu.show([projectionRow({ enabled: false })], { x: 10, y: 10 })
    host.querySelectorAll('.context-segment')[1].click()
    expect(actions).toHaveLength(0)
    expect(host.querySelector('.context-switch').classList.contains('is-disabled')).toBe(true)
  })

  it('draws again from its item (updateItem)', () => {
    const { host, menu } = mount()
    const items = cubeItems()
    menu.show(items, { x: 10, y: 10 })
    const row = items.at(-1)
    row.selected = 'persp'
    menu.updateItem(row)
    expect(host.querySelector('.context-segment[aria-checked="true"]').textContent).toBe('Persp.')
  })
})

describe('the block row (the Size block)', () => {
  it('draws the title line (glyph, label, value, Reset) over a slider spanning the block', () => {
    const { host, menu } = mount()
    menu.show(cubeItems(), { x: 10, y: 10 })
    const block = host.querySelector('.context-block')
    expect(block.getAttribute('role')).toBe('group')
    expect([...block.children].map((c) => c.className)).toEqual(['context-block-top', 'context-block-range'])
    const top = block.querySelector('.context-block-top')
    expect([...top.children].map((c) => c.className)).toEqual(['row-glyph', 'context-block-label', 'context-block-value', 'context-block-note', 'context-block-reset'])
    expect(top.querySelector('.context-block-value').textContent).toBe('100%')
    expect(top.querySelector('.context-block-note').hidden).toBe(true)
    const reset = top.querySelector('.context-block-reset')
    expect(reset.textContent).toBe('Reset')
    expect(reset.disabled).toBe(true)
    const range = block.querySelector('.context-block-range')
    expect([range.type, range.min, range.max, range.step, range.value]).toEqual(['range', '-1', '1', '0.05', '0'])
    expect(range.getAttribute('aria-label')).toBe('Cube size')
    expect(range.getAttribute('aria-valuetext')).toBe('100%')
    expect(range.style.getPropertyValue('--x-fill')).toBe('50%')
  })

  it('reports each value and the edit\'s end, shows the value and its note, and stays open', () => {
    const { host, menu, ranges } = mount()
    menu.show(cubeItems(), { x: 10, y: 10 })
    const range = host.querySelector('.context-block-range')
    range.value = '1'
    range.dispatchEvent(new Event('input', { bubbles: true }))
    expect(host.querySelector('.context-block-value').textContent).toBe('150%')
    const note = host.querySelector('.context-block-note')
    expect([note.hidden, note.textContent]).toEqual([false, 'fits at 145%'])
    expect(range.getAttribute('aria-valuetext')).toBe('150%, fits at 145%')
    expect(range.style.getPropertyValue('--x-fill')).toBe('100%')
    expect(host.querySelector('.context-block-reset').disabled).toBe(false)
    range.dispatchEvent(new Event('change', { bubbles: true }))
    range.dispatchEvent(new Event('pointerup', { bubbles: true }))
    expect(ranges).toEqual([{ phase: 'input', id: 'cube-size', value: 1 }, { phase: 'commit', id: 'cube-size', value: 1 }])
    expect(menu.open).toBe(true)
  })

  it('Reset and a double-click on the slider return the reset value', () => {
    const { host, menu, ranges } = mount()
    menu.show([sizeRow({ value: -1 })], { x: 10, y: 10 })
    expect(host.querySelector('.context-block-value').textContent).toBe('50%')
    host.querySelector('.context-block-reset').click()
    expect(menu.open).toBe(true)
    expect(host.querySelector('.context-block-range').value).toBe('0')
    expect(host.querySelector('.context-block-value').textContent).toBe('100%')
    expect(host.querySelector('.context-block-reset').disabled).toBe(true)
    const range = host.querySelector('.context-block-range')
    range.value = '0.5'
    range.dispatchEvent(new Event('input', { bubbles: true }))
    range.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    expect(range.value).toBe('0')
    expect(ranges.map((r) => `${r.phase} ${r.value}`)).toEqual(['input 0', 'commit 0', 'input 0.5', 'input 0', 'commit 0'])
  })

  it('takes plain strings for text and note, and draws no Reset without a reset value', () => {
    const { host, menu } = mount()
    menu.show([{ row: BLOCK_ROW, id: 'b', label: 'Level', glyph: 'cubeSize', value: 3, min: 0, max: 10, text: 'Three', note: 'of ten' }], { x: 10, y: 10 })
    expect(host.querySelector('.context-block-value').textContent).toBe('Three')
    expect(host.querySelector('.context-block-note').textContent).toBe('of ten')
    expect(host.querySelector('.context-block-reset')).toBeNull()
  })

  it('in the slider, Up and Down move row to row, Enter ends the edit, other keys stay in it', () => {
    const { host, menu, ranges } = mount()
    menu.show(cubeItems(), { x: 10, y: 10 })
    const range = host.querySelector('.context-block-range')
    range.focus()
    const outside = vi.fn()
    document.addEventListener('keydown', outside)
    keyOn(range, 'f')
    expect(outside).not.toHaveBeenCalled()
    document.removeEventListener('keydown', outside)
    range.value = '0.25'
    range.dispatchEvent(new Event('input', { bubbles: true }))
    keyOn(range, 'Enter')
    expect(ranges.at(-1)).toEqual({ phase: 'commit', id: 'cube-size', value: 0.25 })
    // Up goes to the row above (Reset is a row while it can be used); Down goes on to the switch.
    keyOn(range, 'ArrowUp')
    expect(document.activeElement.classList.contains('context-block-reset')).toBe(true)
    keyOn(document.activeElement, 'ArrowDown')
    keyOn(document.activeElement, 'ArrowDown')
    expect(document.activeElement.textContent).toBe('Ortho')
  })

  it('greyed, the slider and Reset are dead and skipped', () => {
    const { host, menu } = mount()
    menu.show([{ id: 'a', label: 'A', enabled: true }, sizeRow({ enabled: false, value: 0.5 }), { id: 'b', label: 'B', enabled: true }], { x: 10, y: 10 })
    expect(host.querySelector('.context-block-range').disabled).toBe(true)
    expect(host.querySelector('.context-block-reset').disabled).toBe(true)
    expect(document.activeElement.dataset.action).toBe('a')
    keyOn(document.activeElement, 'ArrowDown')
    expect(document.activeElement.dataset.action).toBe('b')
  })

  it('draws again from its item, keeping focus on its slider (updateItem)', () => {
    const { host, menu } = mount()
    const items = cubeItems()
    menu.show(items, { x: 10, y: 10 })
    host.querySelector('.context-block-range').focus()
    const size = items.find(isBlockRow)
    size.value = 1
    menu.updateItem(size)
    expect(host.querySelector('.context-block-value').textContent).toBe('150%')
    expect(document.activeElement).toBe(host.querySelector('.context-block-range'))
  })
})

describe('focus and the submenu, as the viewer\'s menus', () => {
  it('from the keyboard the first row takes focus and the arrows walk every control in order', () => {
    const { host, menu } = mount()
    menu.show(cubeItems(), { x: 10, y: 10 })
    const seen = [document.activeElement.dataset.action]
    for (let i = 0; i < 9; i += 1) {
      keyOn(document.activeElement, 'ArrowDown')
      const at = document.activeElement
      seen.push(at.dataset.action || at.className)
    }
    // Reset up and front is greyed (aria-disabled) and still a row, as greyed rows are today; Size's Reset is dead at 100%.
    expect(seen).toEqual(['view-default', 'fit-all', 'cube-up', 'cube-front', 'cube-reset', 'cube-arrows', 'cube-axes', 'context-block-range',
      'tab is-sm context-segment s-active', 'tab is-sm context-segment'])
    expect(host.contains(document.activeElement)).toBe(true)
  })

  it('a pointer over the switch or the block closes an open submenu after the 250 ms grace', () => {
    vi.useFakeTimers()
    const onSubmenu = () => ({ label: 'Up axis', items: [{ id: 'pick', label: '+X', glyph: 'axisX', enabled: true }] })
    const { host, menu } = mount({ onSubmenu })
    menu.show(cubeItems(), { x: 10, y: 10 })
    host.querySelector('[data-action="cube-up"]').dispatchEvent(new MouseEvent('mouseenter'))
    expect(menu.submenuOpen).toBe(true)
    host.querySelector('.context-block').dispatchEvent(new MouseEvent('mouseenter'))
    vi.advanceTimersByTime(200)
    expect(menu.submenuOpen).toBe(true)
    vi.advanceTimersByTime(60)
    expect(menu.submenuOpen).toBe(false)
    host.querySelector('[data-action="cube-up"]').dispatchEvent(new MouseEvent('mouseenter'))
    host.querySelector('.context-switch').dispatchEvent(new MouseEvent('mouseenter'))
    vi.advanceTimersByTime(260)
    expect(menu.submenuOpen).toBe(false)
  })

  it('Escape closes it and gives focus back', () => {
    const opener = document.createElement('button')
    document.body.append(opener)
    opener.focus()
    const { host, menu } = mount()
    menu.show(cubeItems(), { x: 10, y: 10 })
    keyOn(host.querySelector('.context-block-range'), 'Escape')
    expect(menu.open).toBe(false)
    expect(document.activeElement).toBe(opener)
  })
})

describe('the phone bottom sheet', () => {
  it('places full width along the bottom of its bounds, or of the window', () => {
    expect(sheetPlacement({ viewport: { width: 375, height: 812 } })).toEqual({ x: 0, width: 375, bottom: 0, side: 'sheet' })
    expect(sheetPlacement({ bounds: { left: 0, right: 375, top: 56, bottom: 760 }, viewport: { width: 375, height: 812 } }))
      .toEqual({ x: 0, width: 375, bottom: 52, side: 'sheet' })
  })

  it('opens as the sheet and back as a menu at a point', () => {
    const { host, menu } = mount()
    menu.show(cubeItems(), { x: 10, y: 10, sheet: { left: 0, right: 1024, top: 0, bottom: 700 } })
    expect(host.classList.contains('is-sheet')).toBe(true)
    expect(host.dataset.side).toBe('sheet')
    expect([host.style.left, host.style.top, host.style.bottom, host.style.width]).toEqual(['0px', 'auto', `${window.innerHeight - 700}px`, '1024px'])
    menu.close({ focus: false })
    menu.show(cubeItems(), { x: 10, y: 10 })
    expect(host.classList.contains('is-sheet')).toBe(false)
    expect([host.style.bottom, host.style.width]).toEqual(['', ''])
    expect(host.style.top).toBe('10px')
  })

  it('keeps the menu\'s focus rule as a sheet (true: the window)', () => {
    const { host, menu } = mount()
    const items = cubeItems()
    menu.show(items, { x: 10, y: 10, sheet: true })
    expect(host.style.width).toBe(`${window.innerWidth}px`)
    expect(document.activeElement.dataset.action).toBe('view-default')
    // A row settled after opening places the menu again: still the sheet.
    host.style.top = '5px'
    menu.updateItem(items[5])
    expect([host.dataset.side, host.style.top, host.style.bottom]).toEqual(['sheet', 'auto', '0px'])
  })

  // Checkpoint 4 fix 1: one tap on Up axis opened the list (the tap's mouseenter) and the same tap's click picked a row.
  const upList = () => vi.fn(() => ({ label: 'Up axis', heading: 'Up axis', items: ['+X', '−X', '+Y', '−Y', '+Z', '−Z'].map((axis) => ({
    id: 'cube-up-pick', value: axis, label: axis, glyph: `axis${axis[1]}`, radio: true, checked: axis === '+Z', enabled: true })) }))
  const tap = (target) => {
    target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 7 }))
    target.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 7 }))
    for (const type of ['mouseover', 'mouseenter', 'mousedown', 'mouseup']) target.dispatchEvent(new MouseEvent(type, { bubbles: type !== 'mouseenter', cancelable: true }))
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }))
  }

  it('checkpoint 4 fix 1: a tap on Up axis shows the list over the sheet, with a back row; the same tap picks nothing', () => {
    const onSubmenu = upList()
    const { host, menu, actions } = mount({ onSubmenu })
    menu.show(cubeItems(), { x: 10, y: 10, sheet: { left: 0, right: 390, top: 0, bottom: 760 } })
    const up = host.querySelector('[data-action="cube-up"]')
    // Hover alone never opens a list on the sheet.
    up.dispatchEvent(new MouseEvent('mouseenter'))
    expect(menu.submenuOpen).toBe(false)
    tap(up)
    expect(menu.submenuOpen).toBe(true)
    expect(actions).toEqual([])
    const sub = menu.submenu
    expect(sub.hidden).toBe(false)
    expect(sub.classList.contains('is-sheet')).toBe(true)
    expect(sub.dataset.side).toBe('sheet')
    // Over the sheet: its left, bottom and width, at least its height.
    expect([sub.style.left, sub.style.top, sub.style.bottom, sub.style.width]).toEqual([host.style.left, 'auto', host.style.bottom, '390px'])
    expect(sub.style.minHeight).toBe(`${host.offsetHeight}px`)
    // The back row in place of the heading, then the six axes.
    const rows = [...sub.querySelectorAll('button')]
    expect(rows[0].classList.contains('context-back')).toBe(true)
    expect(rows[0].textContent).toBe('Up axis')
    expect(rows[0].getAttribute('aria-label')).toBe('Back, Up axis')
    expect(sub.querySelector('.context-header')).toBeNull()
    expect(rows.slice(1).map((row) => row.getAttribute('aria-label'))).toEqual(['plus X', 'minus X', 'plus Y', 'minus Y', 'plus Z', 'minus Z'])
    expect(document.activeElement).toBe(rows[0])
    // A click left over from the opening tap (no press on the list) picks nothing.
    rows[3].dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }))
    expect(actions).toEqual([])
    expect(menu.open).toBe(true)
    // A tap of its own picks the row and closes the menu.
    tap(rows[3])
    expect(actions.map((entry) => entry.item.value)).toEqual(['+Y'])
    expect(menu.open).toBe(false)
  })

  it('checkpoint 4 fix 1: the back row and Escape go back to the sheet\'s rows; the keyboard picks as before', () => {
    const { host, menu, actions } = mount({ onSubmenu: upList() })
    menu.show(cubeItems(), { x: 10, y: 10, sheet: true })
    const up = host.querySelector('[data-action="cube-up"]')
    tap(up)
    tap(menu.submenu.querySelector('.context-back'))
    expect(menu.submenuOpen).toBe(false)
    expect(menu.open).toBe(true)
    expect(document.activeElement).toBe(host.querySelector('[data-action="cube-up"]'))
    // The keyboard: Enter opens the list, a key's click (detail 0) picks at once.
    keyOn(document.activeElement, 'Enter')
    expect(menu.submenuOpen).toBe(true)
    keyOn(menu.submenu, 'Escape')
    expect(menu.submenuOpen).toBe(false)
    keyOn(document.activeElement, 'Enter')
    menu.submenu.querySelectorAll('button')[2].click()
    expect(actions.map((entry) => entry.item.value)).toEqual(['−X'])
  })

  it('checkpoint 4 fix 1: off the sheet the list opens beside its row on hover, as before', () => {
    const { host, menu } = mount({ onSubmenu: upList() })
    menu.show(cubeItems(), { x: 10, y: 10 })
    host.querySelector('[data-action="cube-up"]').dispatchEvent(new MouseEvent('mouseenter'))
    expect(menu.submenu.classList.contains('is-sheet')).toBe(false)
    expect(menu.submenu.querySelector('.context-header').textContent).toBe('Up axis')
    expect(menu.submenu.querySelector('.context-back')).toBeNull()
    expect([menu.submenu.style.bottom, menu.submenu.style.width]).toEqual(['', ''])
  })
})
