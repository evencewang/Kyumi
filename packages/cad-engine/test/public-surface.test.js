// The engine's public surface (adopt-cad-engine-source task 4.6): the entry exports the eight values the shipped
// 0.1.0-rc.1 bundle exported, and the hand-maintained index.d.ts declares each of them. The real three-cad-viewer loads
// here (through the package's Vite plugin), not the stand-in.
// attach-cad-index-after-view (task 1.3, design Decision 6): two later exports, the indexing wording, which lives in a
// module of its own with its own typings (indexing-reasons.d.ts) and its own package path.
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import * as entry from '../src/index.js'

// The shipped dist-lib/index.js's export list.
const SHIPPED = ['ISSUES_SHORTCUT_GROUP', 'calloutName', 'createLabServices', 'createViewer', 'readDisplayResponse',
  'renderIssueList', 'renderToast', 'withLabDefaults']
// The later exports, each with the change that added it.
const LATER = ['INDEXING_TOOLS', 'indexingReason'] // attach-cad-index-after-view
const ALL = [...SHIPPED, ...LATER].sort()

const declarations = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8')
const declared = (source) => [...source.matchAll(/^export (?:declare )?(?:function|const|let|class) ([A-Za-z_$][\w$]*)/gm)].map((match) => match[1])
const types = declarations('index.d.ts')
const declaredValues = declared(types)

describe('the public surface', () => {
  it('exports exactly the shipped eight values and the later two', () => {
    expect(SHIPPED).toHaveLength(8)
    expect(LATER).toHaveLength(2)
    expect(Object.keys(entry).sort()).toEqual(ALL)
    for (const name of ALL) expect(entry[name]).toBeDefined()
  })

  it('declares each of the shipped eight, and no other value, in index.d.ts', () => {
    expect([...new Set(declaredValues)].sort()).toEqual(SHIPPED)
  })

  it('declares exactly the later two in indexing-reasons.d.ts, which index.d.ts re-exports in one line', () => {
    expect([...new Set(declared(declarations('indexing-reasons.d.ts')))].sort()).toEqual(LATER)
    const lines = types.split('\n').filter((line) => /^export \{[^}]*\} from /.test(line))
    expect(lines).toEqual(["export { indexingReason, INDEXING_TOOLS } from './indexing-reasons';"])
  })

  it('is what the package name resolves to', async () => {
    const byName = await import('@kyumi-ai/cad-engine')
    expect(Object.keys(byName).sort()).toEqual(ALL)
    expect(byName.createViewer).toBe(entry.createViewer)
  })

  it('exports the later two as the subpath\'s own', async () => {
    const bySubpath = await import('@kyumi-ai/cad-engine/indexing-reasons')
    expect(Object.keys(bySubpath).sort()).toEqual(LATER)
    for (const name of LATER) expect(entry[name]).toBe(bySubpath[name])
  })
})
