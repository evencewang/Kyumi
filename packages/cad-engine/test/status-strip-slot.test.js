// The host's status strip slot (show-cad-indexing-progress task 2.6, design Decision 1; contracts Part C, C6): one empty
// box at the bottom centre, directly above the navigation pill, where the app draws its indexing strip while a model's
// index of faces and edges is being made. No dropdown under the tool row reaches it: the slot is part of the bottom chrome,
// so every open dropdown stops 16 px above the strip. Empty, it has no box, so a model that is already ready looks as it
// did. jsdom lays nothing out: the sizes here are given by the test, and the real layout is looked at on /lab-test.
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { BOTTOM_CLEAR_GAP } from '../src/bottom-clear.js'
import { settle, viewBytes } from './support/indexing.js'
import { modelState, mountViewer, until } from './support/mount.js'
import { createServiceSpies, displayResponse, loadRequest } from './support/services.js'

vi.mock('three-cad-viewer', () => import('./support/three-cad-viewer-stand-in.js'))

const ADDITIONS = fs.readFileSync(path.join(__dirname, '..', 'cad-engine-additions.css'), 'utf8')
const VIEWER_HTML = fs.readFileSync(path.join(__dirname, '..', 'src', 'viewer.html'), 'utf8')

let mounted = null
let sheet = null
afterEach(async () => {
  if (mounted) await settle(60)
  mounted?.unmount()
  mounted = null
  sheet?.remove()
  sheet = null
})

async function mount() {
  mounted = mountViewer()
  await mounted.viewer.ready
  return mounted
}

/** The engine's hand-written additions sheet in the page, as the host imports it. */
function withAdditions() {
  sheet = document.createElement('style')
  sheet.textContent = ADDITIONS
  document.head.append(sheet)
}

/** A box as a browser would lay it out; jsdom answers zeros otherwise. */
function layOut(element, { left, top, width, height }) {
  element.getBoundingClientRect = () => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() {} })
}

/** What the host draws into the slot: one strip. */
function strip() {
  const box = document.createElement('div')
  box.className = 'x-notice'
  box.textContent = 'Indexing faces and edges'
  return box
}

// The three dropdowns a person uses on a view (design Decision 1), each by the control that opens it and its panel.
const DROPDOWNS = [['Section', 'tool-section-settings', 'section-settings'], ['Explode', 'tool-explode-settings', 'explode-settings'],
  ['Display', 'tool-display', 'appearance-settings']]
const cap = (panel) => panel.style.getPropertyValue('--x-bottom-clear-max')

describe('the status strip slot (show-cad-indexing-progress 2.6)', () => {
  it('is the viewer\'s statusStrip slot: an empty box, first in the bottom slot, above the bars, the Measure card and the pill', async () => {
    const { viewer, root } = await mount()
    const slot = viewer.slots.statusStrip
    expect(slot).toBeInstanceOf(HTMLElement)
    expect(slot.id).toBe('status-strip-slot')
    const bottom = root.querySelector('#bottom-slot')
    expect([...bottom.children].map((child) => child.id)).toEqual(['status-strip-slot', 'bars-slot', 'measure-card-slot', 'pill-slot'])
    // Nothing in it, not even white space: the no-box rule is `:empty`.
    expect(slot.childNodes).toHaveLength(0)
    expect(VIEWER_HTML).toContain('<div class="status-strip-slot" id="status-strip-slot"></div>')
    // The other two slots are as they were.
    expect(viewer.slots.sideCardBody.id).toBe('side-card-body-slot')
    expect(viewer.slots.toastLane.id).toBe('toast-lane')
  })

  it('has its three rules in the additions sheet: centred, clicks only on its content, no box while empty', () => {
    const rules = ADDITIONS.replace(/\/\*[\s\S]*?\*\//g, '').split('}').map((rule) => rule.trim()).filter((rule) => rule.includes('.status-strip-slot'))
      .map((rule) => rule.replace(/\s+/g, ' '))
    expect(rules).toEqual([
      '.kcv .bottom-slot > .status-strip-slot { display: flex; justify-content: center; min-width: 0; pointer-events: none;',
      '.kcv .status-strip-slot > * { pointer-events: auto;',
      '.kcv .bottom-slot > .status-strip-slot:empty { display: none;',
    ])
  })

  it('has no box while it is empty and one once the host draws into it, and the viewer never writes into it', async () => {
    withAdditions()
    const { viewer } = await mount()
    const slot = viewer.slots.statusStrip
    expect(getComputedStyle(slot).display).toBe('none')
    const box = strip()
    slot.append(box)
    expect(getComputedStyle(slot).display).toBe('flex')
    expect(getComputedStyle(slot).pointerEvents).toBe('none')
    expect(getComputedStyle(box).pointerEvents).toBe('auto')
    box.remove()
    expect(getComputedStyle(slot).display).toBe('none')

    // A view loads, and its index is attached: the slot stays empty through both (the strip is the host's alone).
    mounted.unmount()
    mounted = mountViewer({ services: createServiceSpies({ model: { load: vi.fn(async () => displayResponse(viewBytes())) } }) })
    await mounted.viewer.ready
    await mounted.viewer.load(loadRequest({ indexing: true }))
    await until(() => modelState(mounted.events) === 'viewing', { what: 'the view' })
    await settle(60)
    expect(mounted.viewer.slots.statusStrip.childNodes).toHaveLength(0)
    expect(getComputedStyle(mounted.viewer.slots.statusStrip).display).toBe('none')
  })

  for (const [name, control, panelId] of DROPDOWNS) {
    it(`caps the open ${name} dropdown 16 px above a filled slot, and not at all above an empty one`, async () => {
      const { viewer, root } = await mount()
      const slot = viewer.slots.statusStrip
      const panel = root.querySelector(`#${panelId}`)
      // The dropdown hangs from the row down to the bottom of the stage, over the slot's column.
      layOut(panel, { left: 320, top: 100, width: 300, height: 560 })

      // Empty: the slot has no box, so no size, and it is no part of the bottom chrome.
      root.querySelector(`#${control}`).click()
      await settle()
      expect(panel.hidden).toBe(false)
      expect(viewer.test.toolRow.open).not.toBeNull()
      expect(cap(panel)).toBe('')

      // The host's strip is in the slot, 26 px tall with its top at 500: the dropdown ends at 500 - 16.
      slot.append(strip())
      layOut(slot, { left: 132, top: 500, width: 700, height: 26 })
      root.querySelector('#pill-orbit').click()
      await settle()
      expect(BOTTOM_CLEAR_GAP).toBe(16)
      expect(cap(panel)).toBe(`${500 - BOTTOM_CLEAR_GAP - 100}px`)

      // The strip goes: the cap goes with it.
      slot.replaceChildren()
      layOut(slot, { left: 0, top: 0, width: 0, height: 0 })
      root.querySelector('#pill-pan').click()
      await settle()
      expect(cap(panel)).toBe('')
    })
  }

  it('leaves a dropdown beside the slot\'s column alone', async () => {
    const { viewer, root } = await mount()
    const slot = viewer.slots.statusStrip
    const panel = root.querySelector('#section-settings')
    layOut(panel, { left: 8, top: 100, width: 100, height: 560 })
    slot.append(strip())
    layOut(slot, { left: 132, top: 500, width: 700, height: 26 })
    root.querySelector('#tool-section-settings').click()
    await settle()
    expect(panel.hidden).toBe(false)
    expect(cap(panel)).toBe('')
  })
})
