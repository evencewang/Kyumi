// @vitest-environment node
// The three-cad-viewer externalization (adopt-cad-engine-source task 3.3, design Decision 3): derived again from the
// installed library, it is the committed spec; every name it imports exists in the installed three; the output adds no
// free variable; applied to the installed file it gives the recorded output. A spec that differs in one name, one line
// of a range or its input hash is refused.
import fs from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'

import { derive, libraryFiles, SPEC_FILE, specDifferences } from '../scripts/derive-three-cad-viewer-externals.mjs'
import { applyExternals, externalize, sha256 } from '../vite-plugin.js'

const committed = JSON.parse(fs.readFileSync(SPEC_FILE, 'utf8'))
const library = libraryFiles()
const code = fs.readFileSync(library.esm, 'utf8')
let derived

/** Everything wrong with a spec: how it differs from the derivation, and what applying it to the installed file says. */
function problems(spec) {
  const found = specDifferences(spec, derived.spec)
  try {
    externalize(code, spec, library.esm)
  } catch (error) {
    found.push(error.message)
  }
  return found
}

const copy = () => structuredClone(committed)

describe('the three-cad-viewer externalization', () => {
  beforeAll(async () => {
    derived = await derive(library)
  }, 60_000)

  it('derives the committed spec again from the installed library', () => {
    expect(specDifferences(committed, derived.spec)).toEqual([])
    expect(problems(committed)).toEqual([])
  })

  it('imports only names the installed three exports, and adds no free variable', () => {
    expect(derived.report.missingExports).toEqual([])
    expect(derived.report.newFreeVariables).toEqual([])
    expect(derived.report.keptWrites).toEqual([])
    expect(derived.report.namespaceMatchesThree).toBe(true)
    expect(derived.report.installedThree).toBe('184')
  })

  it('is the shape design Decision 3 records', () => {
    expect(committed.version).toBe('5.0.7')
    expect(committed.input.sha256).toBe('77e12d3fb7f65c5eb4a3fbec48faedc470b98752ecbfd0ecfdcc25149f026746')
    expect(committed.drop).toEqual([[6, 81092], [81106, 81249], [89272, 89453], [91920, 93861], [94070, 95053], [97983, 98440]])
    expect(committed.droppedStatements).toBe(1261)
    expect(committed.input.topLevelStatements).toBe(1727)
    expect(committed.namespace).toBe('THREE')
    expect(committed.imports.three).toHaveLength(100)
    expect(Object.keys(committed.imports).filter((specifier) => specifier !== 'three')).toHaveLength(8)
    expect(committed.guard).toBe('THREE.REVISION !== "184" && console.error("@kyumi-ai/cad-engine: three r" + THREE.REVISION + " is loaded; the viewer is built and tested on three r184, its peer range ~0.184.0.");')
  })

  it('applied to the installed file gives the recorded output: three.js out, the app\'s imported, the guard once', () => {
    const output = externalize(code, committed, library.esm)
    expect(sha256(output)).toBe(committed.output.sha256)
    expect(output.startsWith("import * as THREE from 'three';\n")).toBe(true)
    expect(output).not.toContain("const REVISION = '184';")
    expect(output).not.toContain('//# sourceMappingURL=')
    expect(output.split(committed.guard)).toHaveLength(2)
    expect(output).toContain('window.THREE = THREE;')
  })

  describe('refuses a spec that differs', () => {
    it('in one imported name', () => {
      const spec = copy()
      spec.imports.three = spec.imports.three.slice(1)
      expect(problems(spec).join('\n')).toMatch(/re-derive/i)
      expect(specDifferences(spec, derived.spec)).not.toEqual([])
    })

    it('in a range one line short', () => {
      const spec = copy()
      spec.drop[0] = [spec.drop[0][0], spec.drop[0][1] - 1]
      expect(sha256(applyExternals(code, spec))).not.toBe(committed.output.sha256)
      expect(problems(spec).join('\n')).toMatch(/re-derive/i)
      expect(specDifferences(spec, derived.spec)).not.toEqual([])
    })

    it('in its input hash', () => {
      const spec = copy()
      spec.input.sha256 = '0'.repeat(64)
      expect(() => externalize(code, spec, library.esm)).toThrow(/Re-derive/)
      expect(specDifferences(spec, derived.spec)).not.toEqual([])
    })
  })
})
