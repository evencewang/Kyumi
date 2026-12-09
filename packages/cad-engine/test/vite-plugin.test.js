// @vitest-environment node
// The package's Vite plugin (adopt-cad-engine-source task 3.4, design Decisions 3 to 5), hook by hook: the engine's
// stylesheet imports are inert and only the engine's; the library is externalized only when it is the file the spec
// was derived from; a build that bundled the library without it stops; the development server's pre-bundling.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'

import { cadEngine, INERT_STYLESHEET, libraryEsmFile, sha256 } from '../vite-plugin.js'

const PACKAGE = path.resolve(__dirname, '..')
const ENGINE_MAIN = path.join(PACKAGE, 'src', 'main.js')
const APP_HOST = path.resolve(PACKAGE, '..', '..', 'src', 'components', 'workspace', 'lab-viewer', 'LabViewerHost.tsx')
const spec = JSON.parse(fs.readFileSync(path.join(PACKAGE, 'three-cad-viewer-externals.json'), 'utf8'))
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cad-engine-plugin-'))
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }))

/** A plugin as Vite runs it: config resolved for `command`; its hooks called with a recording build context. */
function started(command = 'build', options = {}) {
  const plugin = cadEngine(options)
  plugin.configResolved({ command })
  const errors = []
  const context = {
    moduleIds: [],
    getModuleIds() { return this.moduleIds[Symbol.iterator]() },
    error(message) { errors.push(message); throw new Error(message) },
  }
  return { plugin, context, errors }
}

describe('the cad-engine Vite plugin', () => {
  it('resolves the engine source\'s stylesheet imports to one empty module', async () => {
    const { plugin } = started()
    for (const sheet of ['./style.css', '../vendor/kyumi.css', './confirm-box.css', 'three-cad-viewer/css']) {
      expect(plugin.resolveId(sheet, ENGINE_MAIN)).toBe(INERT_STYLESHEET)
    }
    expect(plugin.resolveId('./style.css', `${ENGINE_MAIN}?v=1`)).toBe(INERT_STYLESHEET)
    expect(await plugin.load(INERT_STYLESHEET)).toBe('')
  })

  it('leaves the app\'s stylesheet imports and the engine\'s other imports alone', () => {
    const { plugin } = started()
    expect(plugin.resolveId('@kyumi-ai/cad-engine/cad-engine.css', APP_HOST)).toBeNull()
    expect(plugin.resolveId('@kyumi-ai/cad-engine/restyle-a.css', APP_HOST)).toBeNull()
    expect(plugin.resolveId('./tree.css', path.join(PACKAGE, '..', '..', 'src', 'index.tsx'))).toBeNull()
    expect(plugin.resolveId('./cad-state.js', ENGINE_MAIN)).toBeNull()
    expect(plugin.resolveId('three-cad-viewer', ENGINE_MAIN)).toBeNull()
    expect(plugin.resolveId('./style.css', undefined)).toBeNull()
  })

  it('externalizes the installed library: the recorded output, importing the app\'s three', () => {
    const { plugin } = started()
    const file = libraryEsmFile()
    const loaded = plugin.load(file)
    expect(sha256(loaded.code)).toBe(spec.output.sha256)
    expect(loaded.code.startsWith("import * as THREE from 'three';")).toBe(true)
    expect(loaded.map).toBeNull()
    expect(plugin.load(`${file}?v=abc123`).code).toBe(loaded.code)
    expect(plugin.load(path.join(PACKAGE, 'src', 'main.js'))).toBeNull()
  })

  it('stops with "re-derive" on a library file with another hash', () => {
    const changed = path.join(scratch, 'three-cad-viewer', 'dist', 'three-cad-viewer.esm.js')
    fs.mkdirSync(path.dirname(changed), { recursive: true })
    fs.writeFileSync(changed, `${fs.readFileSync(libraryEsmFile(), 'utf8')}\n// a patch release\n`)
    const { plugin } = started('build', { library: changed })
    expect(() => plugin.load(changed)).toThrow(/re-derive/i)
  })

  it('stops a build that bundled the library without the externalization', () => {
    const { plugin, context, errors } = started('build')
    context.moduleIds = [ENGINE_MAIN, libraryEsmFile()]
    expect(() => plugin.buildEnd.call(context)).toThrow(/without its three.js externalization/)
    expect(errors).toHaveLength(1)

    const other = path.join(scratch, 'node_modules', 'three-cad-viewer', 'dist', 'three-cad-viewer.js')
    const second = started('build')
    second.context.moduleIds = [other]
    expect(() => second.plugin.buildEnd.call(second.context)).toThrow(/without its three.js externalization/)
  })

  it('lets a build through that externalized the library, and checks nothing outside a build', () => {
    const { plugin, context, errors } = started('build')
    plugin.load(libraryEsmFile())
    context.moduleIds = [ENGINE_MAIN, libraryEsmFile()]
    expect(() => plugin.buildEnd.call(context)).not.toThrow()

    const served = started('serve')
    served.context.moduleIds = [libraryEsmFile()]
    expect(() => served.plugin.buildEnd.call(served.context)).not.toThrow()
    expect(() => plugin.buildEnd.call(context, new Error('an earlier failure'))).not.toThrow()
    expect(errors).toEqual([])
  })

  it('keeps the library out of the development server\'s pre-bundling and pre-bundles three with its addons', () => {
    const { plugin } = started('serve')
    const { optimizeDeps } = plugin.config()
    expect(optimizeDeps.exclude).toEqual(['three-cad-viewer'])
    expect(optimizeDeps.include).toEqual(['three', ...Object.keys(spec.imports).filter((specifier) => specifier !== 'three')])
    expect(optimizeDeps.include).toHaveLength(9)
  })
})
