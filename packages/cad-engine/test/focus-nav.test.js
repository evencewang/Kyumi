// Card 01d (KYU-275, picks 1A 2A 3A 4A 5A): focus rings in the viewer only in keyboard navigation mode. Tab or Shift+Tab
// into or inside the root puts `is-kbd-nav` on it; Esc, shortcuts, arrows and Enter do not; any pointerdown takes it off;
// dispose takes the listeners down. The sheet test reads the rule text (jsdom applies no stylesheet): every compiled
// `.kcv` :focus-visible selector that draws a ring has its `.kcv:not(.is-kbd-nav)` neutraliser in the additions sheet.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createFocusNav, KBD_NAV_CLASS, navKey } from '../src/focus-nav.js'
import { mountViewer } from './support/mount.js'

vi.mock('three-cad-viewer', () => import('./support/three-cad-viewer-stand-in.js'))

const key = (target, init) => target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
const pointerdown = (target) => target.dispatchEvent(new Event('pointerdown', { bubbles: true }))

const cleanups = []
afterEach(() => { while (cleanups.length) cleanups.pop()() })

const setUp = () => {
  const root = document.createElement('div')
  const inner = document.createElement('button')
  const outside = document.createElement('button')
  root.append(inner)
  document.body.append(root, outside)
  const nav = createFocusNav({ doc: document, root })
  cleanups.push(() => { nav.dispose(); root.remove(); outside.remove() })
  return { root, inner, outside, nav }
}

describe('keyboard navigation mode (focus-nav.js)', () => {
  it('starts without the class', () => {
    const { root, nav } = setUp()
    expect(root.classList.contains(KBD_NAV_CLASS)).toBe(false)
    expect(nav.active).toBe(false)
  })

  it('turns on with Tab or Shift+Tab inside the root', () => {
    const { root, inner } = setUp()
    key(inner, { key: 'Tab' })
    expect(root.classList.contains(KBD_NAV_CLASS)).toBe(true)
    pointerdown(inner)
    key(inner, { key: 'Tab', shiftKey: true })
    expect(root.classList.contains(KBD_NAV_CLASS)).toBe(true)
  })

  it('stays off for Esc, shortcuts, arrows, Enter and Tab with Cmd, Ctrl or Alt', () => {
    const { root, inner } = setUp()
    for (const init of [{ key: 'Escape' }, { key: 'f' }, { key: 'F' }, { key: 'ArrowLeft' }, { key: 'Enter' }, { key: ' ' },
      { key: 'Tab', metaKey: true }, { key: 'Tab', ctrlKey: true }, { key: 'Tab', altKey: true }]) key(inner, init)
    expect(root.classList.contains(KBD_NAV_CLASS)).toBe(false)
    expect(navKey({ key: 'Tab', shiftKey: true })).toBe(true)
    expect(navKey({ key: 'Escape' })).toBe(false)
  })

  it('turns on when a Tab pressed outside moves focus into the root, and not when it lands outside', () => {
    const { root, inner, outside } = setUp()
    key(outside, { key: 'Tab' })
    expect(root.classList.contains(KBD_NAV_CLASS)).toBe(false)
    outside.focus()
    outside.blur()
    expect(root.classList.contains(KBD_NAV_CLASS)).toBe(false)
    key(outside, { key: 'Tab' })
    inner.focus()
    expect(root.classList.contains(KBD_NAV_CLASS)).toBe(true)
    inner.blur()
  })

  it('a Tab outside followed by a click into the root stays off', () => {
    const { root, inner, outside } = setUp()
    key(outside, { key: 'Tab' })
    pointerdown(inner)
    inner.focus()
    expect(root.classList.contains(KBD_NAV_CLASS)).toBe(false)
    inner.blur()
  })

  it('any pointerdown anywhere turns it off', () => {
    const { root, inner, outside } = setUp()
    key(inner, { key: 'Tab' })
    pointerdown(outside)
    expect(root.classList.contains(KBD_NAV_CLASS)).toBe(false)
    key(inner, { key: 'Tab' })
    pointerdown(document.body)
    expect(root.classList.contains(KBD_NAV_CLASS)).toBe(false)
  })

  it('dispose removes the listeners and the class', () => {
    const { root, inner, nav } = setUp()
    key(inner, { key: 'Tab' })
    nav.dispose()
    expect(root.classList.contains(KBD_NAV_CLASS)).toBe(false)
    key(inner, { key: 'Tab' })
    expect(root.classList.contains(KBD_NAV_CLASS)).toBe(false)
  })

  it('removes exactly the listeners it added', () => {
    const doc = { addEventListener: vi.fn(), removeEventListener: vi.fn() }
    const nav = createFocusNav({ doc, root: document.createElement('div') })
    expect(doc.addEventListener.mock.calls.map(([type, , capture]) => [type, capture]))
      .toEqual([['keydown', true], ['focusin', true], ['pointerdown', true]])
    nav.dispose()
    expect(doc.removeEventListener.mock.calls).toEqual(doc.addEventListener.mock.calls)
  })

  it('is wired on a mounted viewer and taken down at dispose', () => {
    const { root, unmount } = mountViewer()
    const stage = root.querySelector('.lab-stage')
    key(stage, { key: 'Tab' })
    expect(root.classList.contains(KBD_NAV_CLASS)).toBe(true)
    pointerdown(stage)
    expect(root.classList.contains(KBD_NAV_CLASS)).toBe(false)
    key(stage, { key: 'Tab' })
    unmount()
    expect(root.classList.contains(KBD_NAV_CLASS)).toBe(false)
    document.body.append(root)
    key(root, { key: 'Tab' })
    expect(root.classList.contains(KBD_NAV_CLASS)).toBe(false)
    root.remove()
  })
})

// The selectors of a sheet, each rule's list split at its top-level commas, inside at-rules too.
const selectorsOf = (css) => {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const out = []
  let buffer = ''
  const stack = []
  for (const ch of text) {
    if (ch === '{') { stack.push(buffer.trim()); buffer = '' } else if (ch === '}') {
      const head = stack.pop()
      if (buffer.trim() && head && !head.startsWith('@')) out.push(head)
      buffer = ''
    } else buffer += ch
  }
  const split = (list) => {
    const parts = []
    let depth = 0
    let part = ''
    for (const ch of list) {
      if (ch === '(') depth += 1
      if (ch === ')') depth -= 1
      if (ch === ',' && depth === 0) { parts.push(part.trim()); part = '' } else part += ch
    }
    parts.push(part.trim())
    return parts
  }
  return out.flatMap(split).map((selector) => selector.replace(/\s*>\s*/g, ' > ').replace(/\s+/g, ' ').replace(/::?after\b/, '::after'))
}
const sheet = (path) => readFileSync(resolve(__dirname, '..', path), 'utf8')

// Rules that draw no ring (a tint, a shown eye or bin), text entry, and the quiet return (already no outline).
const NO_RING = new Set([
  '.kcv .hit.is-verb:focus-visible', '.kcv .hit.is-verb.s-selected:focus-visible',
  '.kcv .row-more-menu .row:focus-visible', '.kcv .x-tree-item:focus-visible > .x-tree-row .x-tree-eye',
  '.kcv .side-issues .pin-tile:has(:focus-visible) .pin-row-delete',
  '.kcv .selection-context-menu .context-action:focus-visible:not(.is-disabled)',
  '.kcv .place-pin-menu .ppm-check input:focus-visible', '.kcv .place-pin-menu .ppm-action:focus-visible',
  '.kcv .x-quiet-focus:focus-visible', '.kcv .lab-stage.x-quiet-focus:focus-visible::after',
])
const TEXT_ENTRY = new Set(['.kcv .tool-settings .x-hex:focus-visible', '.kcv .tool-settings .x-hex.is-bad:focus-visible', '.kcv .x-search:focus-visible'])
const NON_TEXT_INPUTS = ['checkbox', 'radio', 'range', 'color', 'button', 'submit', 'reset', 'file', 'image']
// The neutralisers a compiled selector needs; by default the same selector under `.kcv:not(.is-kbd-nav)`.
const neutralisersFor = (selector) => {
  if (selector === '.kcv input:focus-visible') return NON_TEXT_INPUTS.map((type) => `.kcv:not(.is-kbd-nav) input[type=${type}]:focus-visible`)
  if (selector === '.kcv .pin-marker:focus-visible') return ['.kcv:not(.is-kbd-nav) .pin-marker:focus-visible:not(.is-lit)']
  return [selector.replace(/^\.kcv /, '.kcv:not(.is-kbd-nav) ')]
}

describe('the ring rules in keyboard navigation mode only (sheets)', () => {
  const additions = selectorsOf(sheet('cad-engine-additions.css'))
  const compiled = ['cad-engine.css', 'cad-engine-additions.css', 'restyle-a.css']
    .flatMap((path) => selectorsOf(sheet(path)))
    .filter((selector) => /^\.kcv(\.kcv)? /.test(selector) && selector.includes(':focus-visible'))

  it('finds the compiled sheet\'s ring rules', () => {
    expect(compiled.length).toBeGreaterThan(40)
    expect(compiled).toContain('.kcv .lab-stage:focus-visible::after')
  })

  it('has a :not(.is-kbd-nav) neutraliser for every ring drawn on :focus-visible inside .kcv', () => {
    const missing = compiled.filter((selector) => !NO_RING.has(selector) && !TEXT_ENTRY.has(selector))
      .flatMap(neutralisersFor).filter((wanted) => !additions.includes(wanted))
    expect(missing).toEqual([])
  })

  it('takes the stage frame off and leaves text entry out of the catch-all', () => {
    expect(sheet('cad-engine-additions.css')).toMatch(/\.kcv:not\(\.is-kbd-nav\) \.lab-stage:focus-visible::after \{ content: none; \}/)
    const catchAll = additions.find((selector) => selector.startsWith('.kcv:not(.is-kbd-nav) :focus-visible:where('))
    expect(catchAll).toBeDefined()
    for (const part of [':not(textarea)', ':not([contenteditable])', ':not(input:not([type=checkbox])']) expect(catchAll).toContain(part)
    for (const selector of TEXT_ENTRY) expect(additions).not.toContain(selector.replace(/^\.kcv /, '.kcv:not(.is-kbd-nav) '))
  })
})
