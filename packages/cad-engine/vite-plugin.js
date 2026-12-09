// @kyumi-ai/cad-engine/vite: what the app's Vite needs to compile the engine from its source (adopt-cad-engine-source,
// design Decisions 3 to 5). vite.config.ts and vitest.config.ts add `cadEngine()`; nothing else uses this file.
//
// 1. The engine source's stylesheet imports (the 14 engine sheets and `three-cad-viewer/css`, src/main.js:2-20) resolve
//    to one empty module: the engine's styles come only from the compiled cad-engine.css the app imports (Decision 4).
// 2. `load` of the published three-cad-viewer ESM applies three-cad-viewer-externals.json, checked by hash on the way in
//    and out: the library's inlined three.js goes and the app's single copy is imported instead, as the shipped bundle
//    did (Decision 3). A different file stops with "re-derive"; a build that bundled the library without the
//    externalization stops in `buildEnd`.
// 3. The development server: three-cad-viewer stays out of esbuild's pre-bundling (its output must come from `load`),
//    and three with the eight addons the library imports are pre-bundled up front, so the first open does not reload.

import crypto from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const PACKAGE_ROOT = path.dirname(fileURLToPath(import.meta.url))
const SPEC_FILE = path.join(PACKAGE_ROOT, 'three-cad-viewer-externals.json')
export const INERT_STYLESHEET = '\0kyumi-cad-engine:inert-stylesheet'
const LIBRARY_FILE = /[\\/]three-cad-viewer[\\/]dist[\\/][^\\/]+\.js$/

export const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex')

const clean = (id) => id.split('?')[0]
const real = (file) => {
  try {
    return fs.realpathSync(file)
  } catch {
    return file
  }
}

/**
 * The spec applied to the library's code, with no checks: the import lines and the guard, then every line outside the
 * dropped ranges (1-based, inclusive), without the trailing source-map comment (its map describes the original file).
 */
export function applyExternals(code, spec) {
  const lines = code.split('\n')
  const keep = new Array(lines.length).fill(true)
  for (const [from, to] of spec.drop) for (let line = from; line <= to; line += 1) keep[line - 1] = false
  if (spec.sourceMappingURL === 'removed') {
    const last = lines.findLastIndex((line) => line.startsWith('//# sourceMappingURL='))
    if (last >= 0) keep[last] = false
  }
  const head = []
  if (spec.namespace) head.push(`import * as ${spec.namespace} from 'three';`)
  for (const [specifier, names] of Object.entries(spec.imports)) {
    const list = names.map(([exported, local]) => (exported === local ? exported : `${exported} as ${local}`)).join(', ')
    head.push(`import { ${list} } from '${specifier}';`)
  }
  head.push(spec.guard)
  return [...head, ...lines.filter((_, index) => keep[index])].join('\n')
}

/** The spec applied with its checks: the library file it was derived from in, the output it recorded out. */
export function externalize(code, spec, file = 'three-cad-viewer.esm.js') {
  const input = sha256(code)
  const rederive = 'Re-derive its three.js externalization: node packages/cad-engine/scripts/derive-three-cad-viewer-externals.mjs, then review three-cad-viewer-externals.json and the viewer.'
  if (input !== spec.input.sha256) {
    throw new Error(`@kyumi-ai/cad-engine: ${file} is not the three-cad-viewer ${spec.version} file the externalization was derived from (sha256 ${input}, expected ${spec.input.sha256}). ${rederive}`)
  }
  const output = applyExternals(code, spec)
  const result = sha256(output)
  if (result !== spec.output.sha256) {
    throw new Error(`@kyumi-ai/cad-engine: the externalized ${file} is not the recorded output (sha256 ${result}, expected ${spec.output.sha256}). ${rederive}`)
  }
  return output
}

/** The installed library's ESM file, next to the entry this package resolves (three-cad-viewer exports no package.json). */
export function libraryEsmFile(packageRoot = PACKAGE_ROOT) {
  const require = createRequire(path.join(packageRoot, 'package.json'))
  return path.join(path.dirname(real(require.resolve('three-cad-viewer'))), 'three-cad-viewer.esm.js')
}

/**
 * The plugin. `options` exist for the package's own tests: another spec, library file or source folder.
 * @param {{spec?: object, library?: string, sourceDir?: string}} [options]
 */
export function cadEngine(options = {}) {
  const spec = options.spec ?? JSON.parse(fs.readFileSync(SPEC_FILE, 'utf8'))
  const sourceDir = real(options.sourceDir ?? path.join(PACKAGE_ROOT, 'src')) + path.sep
  let library = options.library ? real(options.library) : null
  const libraryFile = () => (library ??= real(libraryEsmFile()))
  const externalized = new Set()
  let command = 'serve'
  const inEngine = (importer) => {
    const file = clean(importer)
    return file.startsWith(sourceDir) || (file.includes('cad-engine') && real(file).startsWith(sourceDir))
  }
  return {
    name: 'kyumi-cad-engine',
    enforce: 'pre',
    config() {
      const addons = Object.keys(spec.imports).filter((specifier) => specifier !== 'three')
      return { optimizeDeps: { exclude: ['three-cad-viewer'], include: ['three', ...addons] } }
    },
    configResolved(config) {
      command = config.command
    },
    resolveId(source, importer) {
      if (!importer || !inEngine(importer)) return null
      const target = clean(source)
      return target.endsWith('.css') || target === 'three-cad-viewer/css' ? INERT_STYLESHEET : null
    },
    load(id) {
      if (id === INERT_STYLESHEET) return ''
      const file = clean(id)
      if (!file.endsWith('three-cad-viewer.esm.js') || real(file) !== libraryFile()) return null
      const code = externalize(fs.readFileSync(file, 'utf8'), spec, file)
      externalized.add(real(file))
      return { code, map: null }
    },
    buildEnd(error) {
      if (error || command !== 'build') return
      for (const id of this.getModuleIds()) {
        const file = clean(id)
        if (LIBRARY_FILE.test(file) && !externalized.has(real(file))) {
          this.error(`@kyumi-ai/cad-engine: ${file} was bundled without its three.js externalization, so the build would ship a second three.js. Only ${libraryFile()} is externalized; resolve three-cad-viewer to it.`)
        }
      }
    },
  }
}

export default cadEngine
