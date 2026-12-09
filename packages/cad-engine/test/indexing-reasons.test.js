// The indexing wording and the gate maps (attach-cad-index-after-view tasks 1.2 and 1.3; design Decisions 6 and 7;
// contracts Part C, C7): one module of words with no import, on two export paths, and the maps that say which of the
// engine's actions, menu items and row panels wait for the index, each naming one of its labels.
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { groundMenuItems, geometryMenuItems } from '../src/context-menus.js'
import { INDEXING_ACTIONS, INDEXING_MENU_ITEMS, INDEXING_PANELS } from '../src/indexing-gates.js'
import { INDEXING_TOOLS, indexingReason } from '../src/indexing-reasons.js'
import { ACTION_BUTTONS, LAB_SHORTCUTS } from '../src/lab-keymap.js'
import { PANEL_IDS } from '../src/row.js'
import { treeMenuItems } from '../src/tree.js'

const SOURCE = path.join(__dirname, '..', 'src')
const read = (name) => fs.readFileSync(path.join(SOURCE, name), 'utf8')

// The statements that would make a module load another one: an import (static, bare or dynamic), a re-export, a require.
// Comments are taken out first, so the words "import" and "re-export" may be written in them.
const withoutComments = (source) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
const loads = (source) => withoutComments(source).match(/\bimport\s*(?:[\w${},*\s]+from\s*)?['"`(]|\bexport\s+(?:\*|\{[^}]*\})\s*from\b|\brequire\s*\(/g) ?? []

// C7's twelve labels, in its order.
const LABELS = {
  measure: 'Measure', snapping: 'Snapping', placePin: 'Place Pin', pin: 'The pin', gdt: 'GD&T', annotate: 'Annotate', annotations: 'The annotations list',
  pins: 'The pin list', normalTo: 'Normal to', faceSection: 'A section from a face', cutSurfaces: 'Cut surface fill', properties: 'Properties',
}

describe('the indexing wording (design Decision 6)', () => {
  it('holds C7\'s twelve labels, in its order, frozen', () => {
    expect(Object.entries(INDEXING_TOOLS)).toEqual(Object.entries(LABELS))
    expect(Object.isFrozen(INDEXING_TOOLS)).toBe(true)
  })

  it('gives both sentences for every label', () => {
    for (const label of Object.values(INDEXING_TOOLS)) {
      expect(indexingReason(label)).toBe(`${label} is available when indexing finishes.`)
      expect(indexingReason(label, {})).toBe(`${label} is available when indexing finishes.`)
      expect(indexingReason(label, { failed: false })).toBe(`${label} is available when indexing finishes.`)
      expect(indexingReason(label, { failed: true })).toBe(`${label} needs the index, and indexing failed.`)
    }
    expect(indexingReason(INDEXING_TOOLS.measure)).toBe('Measure is available when indexing finishes.')
    expect(indexingReason(INDEXING_TOOLS.placePin)).toBe('Place Pin is available when indexing finishes.')
    // The app's own label, for the pin of an opened issue (row 32).
    expect(indexingReason(INDEXING_TOOLS.pin)).toBe('The pin is available when indexing finishes.')
    expect(indexingReason(INDEXING_TOOLS.measure, { failed: true })).toBe('Measure needs the index, and indexing failed.')
  })

  it('has no import and no re-export: the words load no other engine code', () => {
    expect(loads(read('indexing-reasons.js'))).toEqual([])
    expect(Object.keys({ INDEXING_TOOLS, indexingReason })).toEqual(['INDEXING_TOOLS', 'indexingReason'])
    // The check itself sees each form it guards against (it would fail on a module that gained one).
    for (const statement of ["import {a} from './b.js';", "import './b.js';", "import * as b from \"./b.js\";", "const b = await import('./b.js');",
      "export {a} from './b.js';", "export * from './b.js';", "const b = require('./b.js');"]) {
      expect(loads(`export const x = 1;\n${statement}\n`), statement).toHaveLength(1)
    }
    expect(loads("// import {a} from './b.js'\n/* export * from './b.js' */\nexport const important = 'import nothing';\n")).toEqual([])
  })

  it('resolves from @kyumi-ai/cad-engine/indexing-reasons, with exactly its two exports', async () => {
    const bySubpath = await import('@kyumi-ai/cad-engine/indexing-reasons')
    expect(Object.keys(bySubpath).sort()).toEqual(['INDEXING_TOOLS', 'indexingReason'])
    expect(bySubpath.indexingReason).toBe(indexingReason)
    expect(bySubpath.INDEXING_TOOLS).toBe(INDEXING_TOOLS)
    const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'))
    expect(manifest.exports['./indexing-reasons']).toEqual({ types: './indexing-reasons.d.ts', import: './src/indexing-reasons.js' })
  })
})

describe('the gate maps (design Decision 7)', () => {
  const labelled = (map) => Object.fromEntries(Object.entries(map).map(([id, tool]) => [id, INDEXING_TOOLS[tool]]))

  it('every action, menu item and panel that waits names a label', () => {
    expect(labelled(INDEXING_ACTIONS)).toEqual({
      measure: 'Measure', keep: 'Measure', 'snap-toggle': 'Snapping', comment: 'Place Pin', gdt: 'GD&T', annotate: 'Annotate', 'normal-to': 'Normal to',
      properties: 'Properties', 'annotations-list': 'The annotations list', 'next-pin': 'The pin list', 'previous-pin': 'The pin list',
    })
    expect(labelled(INDEXING_MENU_ITEMS)).toEqual({ measure: 'Measure', comment: 'Place Pin', 'normal-to': 'Normal to', properties: 'Properties' })
    expect(labelled(INDEXING_PANELS)).toEqual({ measure: 'Measure', snap: 'Snapping', annotate: 'Annotate', gdt: 'GD&T', properties: 'Properties',
      annots: 'The annotations list' })
    for (const map of [INDEXING_ACTIONS, INDEXING_MENU_ITEMS, INDEXING_PANELS]) {
      expect(Object.isFrozen(map)).toBe(true)
      for (const tool of Object.values(map)) expect(Object.hasOwn(INDEXING_TOOLS, tool), tool).toBe(true)
    }
  })

  it('names only ids the engine has: its actions, its menu items and its row panels', () => {
    const actions = new Set([...Object.keys(ACTION_BUTTONS), ...LAB_SHORTCUTS.map((entry) => entry.action)])
    for (const action of Object.keys(INDEXING_ACTIONS)) expect(actions.has(action), action).toBe(true)
    for (const panel of Object.keys(INDEXING_PANELS)) expect(Object.hasOwn(PANEL_IDS, panel), panel).toBe(true)
    const comment = { id: 'comment', label: 'Place Pin', enabled: true }
    const menuIds = new Set([
      ...geometryMenuItems({ comment, title: 'Part' }), ...groundMenuItems({ selection: { comment } }), ...treeMenuItems({}),
    ].map((item) => item.id).filter(Boolean))
    for (const item of Object.keys(INDEXING_MENU_ITEMS)) expect(menuIds.has(item), item).toBe(true)
  })

  it('is internal: it loads nothing, no package path leads to it, and the entry does not export it', () => {
    expect(loads(read('indexing-gates.js'))).toEqual([])
    const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'))
    expect(JSON.stringify(manifest.exports)).not.toContain('indexing-gates')
    expect(read('index.js')).not.toContain('indexing-gates')
  })
})
