// The one name rule for parts (pin-model.js `readableName`; the tree, the pins, Properties and the notices read it). A
// STEP file written by OpenCASCADE names a product that had no name "Open CASCADE STEP translator 7.9 1": the
// exporter's placeholder, so the tree's top line falls back to the file's name and a part reads "Part". The assembly
// tree is the one our converter builds for such a file (one plate, written unnamed by OCCT 7.9.3's STEP writer).
import { describe, expect, it } from 'vitest'

import { buildAssemblyIndex } from '../src/cad-state.js'
import { cleanName, normalizePin, occurrenceLabels, readableName } from '../src/pin-model.js'
import { treeLabels, treeTop } from '../src/tree.js'

const PLACEHOLDER = 'Open CASCADE STEP translator 7.9 1'

const occPlateTree = () => ({
  id: '/assembly', name: 'Model', partIds: ['/model/solid-1'],
  children: [{ id: '/assembly/1', name: PLACEHOLDER, sourceName: PLACEHOLDER, definitionName: PLACEHOLDER, children: [], partIds: ['/model/solid-1'] }],
})

describe('the part name rule', () => {
  it('reads an exporter placeholder as no name, whatever its version, number or case', () => {
    // OCCT numbers nested products by level ("7.9 11.1"), as in the converter's golden files.
    for (const name of [PLACEHOLDER, 'Open CASCADE STEP translator 7.9 11.1', 'Open CASCADE STEP translator 6.8 12', '  open cascade STEP Translator 7.4  ', 'Open CASCADE STEP translator']) {
      expect(readableName(name), name).toBe('')
    }
  })

  it('keeps every other name, a name that only mentions OpenCASCADE included', () => {
    for (const name of ['Bracket', 'khung máy:1', 'Open CASCADE bracket', 'STEP translator mount', 'My Open CASCADE STEP translator part']) {
      expect(readableName(name), name).toBe(name)
    }
    expect(readableName('/assembly/1')).toBe('')
    expect(readableName('??????')).toBe('')
  })

  it('names a placeholder part "Part", its occurrence kept', () => {
    expect(cleanName(PLACEHOLDER)).toBe('Part')
    expect(cleanName(`${PLACEHOLDER} (2 of 3)`)).toBe('Part (2 of 3)')
    // Two occurrences of one unnamed definition.
    const leaf = (index) => ({ id: `/assembly/1/${index}`, name: PLACEHOLDER, definitionName: PLACEHOLDER, children: [], partIds: [`/model/solid-${index}`] })
    const parts = [1, 2].map((index) => ({ id: `/model/solid-${index}`, name: PLACEHOLDER }))
    const assembly = buildAssemblyIndex({ id: '/assembly', name: 'Model', children: [leaf(1), leaf(2)] }, parts)
    expect([...occurrenceLabels(assembly).values()]).toEqual(['Part (1 of 2)', 'Part (2 of 2)'])
  })

  it('reads a pin saved with the placeholder as on "Part"', () => {
    const anchor = { v: 1, frame: 'source-mm', target: 'face', partId: '/model/solid-1', occurrenceLabel: `${PLACEHOLDER} (1 of 2)`, entity: { kind: 'face', index: 3 } }
    expect(normalizePin({ id: 'pin-1', title: 'Add radius', position: { x: 0, y: 0, z: 0 }, anchor }).anchor.occurrenceLabel).toBe('Part (1 of 2)')
  })

  it('puts the file\'s name on the tree\'s top line instead of the placeholder', () => {
    const assembly = buildAssemblyIndex(occPlateTree(), [{ id: '/model/solid-1', name: PLACEHOLDER }])
    const top = treeTop(assembly, 'SB Sample Bowl.step')
    expect(top).toEqual({ node: assembly.byId.get('/assembly/1'), name: 'SB Sample Bowl.step' })
    expect(treeLabels(assembly, top).get('/assembly/1')).toBe('SB Sample Bowl.step')
    expect(treeTop(assembly, '').name).toBe('Model')
  })

  it('keeps a named top line as it is', () => {
    const tree = occPlateTree()
    tree.children[0] = { ...tree.children[0], name: 'Sample bowl', sourceName: 'Sample bowl', definitionName: 'Sample bowl' }
    const assembly = buildAssemblyIndex(tree, [{ id: '/model/solid-1', name: 'Sample bowl' }])
    expect(treeTop(assembly, 'SB Sample Bowl.step').name).toBe('Sample bowl')
  })
})
