#!/usr/bin/env node
// Derives three-cad-viewer-externals.json: how the engine's build takes three.js out of the published
// `three-cad-viewer` ESM file and imports the app's copy instead, as the shipped 0.1.0-rc.1 bundle did
// (adopt-cad-engine-source, design Decision 3).
//
// The published `dist/three-cad-viewer.esm.js` inlines three.js r184 (core, module and eight addons) and a frozen
// `THREE` namespace object of three's exports. This script parses the file (acorn), attributes each top-level statement
// through the published `dist/three-cad-viewer.esm.js.map` (@jridgewell/trace-mapping), drops the statements that map
// only to three.js's sources and the namespace, and imports back exactly the dropped bindings that the kept code still
// references, found by scope analysis (eslint-scope). The result is a spec, reviewed and committed; the package's Vite
// plugin (vite-plugin.js) applies it, checked by hash, and never derives at build time.
//
//   node packages/cad-engine/scripts/derive-three-cad-viewer-externals.mjs          writes the spec
//   node packages/cad-engine/scripts/derive-three-cad-viewer-externals.mjs --check  compares with the committed spec
//
// A three-cad-viewer bump: change the pin in packages/cad-engine/package.json, install, run this script, review the
// new spec (its ranges and imports), run the externalization test and check the viewer in a browser.

import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { TraceMap, decodedMappings } from '@jridgewell/trace-mapping'
import * as acorn from 'acorn'
import * as eslintScope from 'eslint-scope'

import { applyExternals, sha256 } from '../vite-plugin.js'

export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const SPEC_FILE = path.join(PACKAGE_ROOT, 'three-cad-viewer-externals.json')

/** three.js's own sources in the library's map: the two builds and the addons from examples/jsm. */
const THREE_SOURCE = /(?:^|\/)node_modules\/three\/(build\/three\.(?:core|module)\.js|examples\/jsm\/.+\.js)$/

/** The shipped bundle's guard (dist-lib/index.js:14), word for word, over this file's namespace import. */
export const GUARD = 'THREE.REVISION !== "184" && console.error("@kyumi-ai/cad-engine: three r" + THREE.REVISION + " is loaded; the viewer is built and tested on three r184, its peer range ~0.184.0.");'

/** The installed library's ESM file and its map, found next to the entry the package resolves. */
export function libraryFiles(packageRoot = PACKAGE_ROOT) {
  const require = createRequire(path.join(packageRoot, 'package.json'))
  const entry = fs.realpathSync(require.resolve('three-cad-viewer'))
  const esm = path.join(path.dirname(entry), 'three-cad-viewer.esm.js')
  const manifest = JSON.parse(fs.readFileSync(path.join(path.dirname(entry), '..', 'package.json'), 'utf8'))
  return { esm, map: `${esm}.map`, version: manifest.version }
}

const parse = (code) => acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'module', locations: true, ranges: true })
const analyze = (ast) => eslintScope.analyze(ast, { ecmaVersion: 2026, sourceType: 'module', fallback: 'iteration' })

/** The specifier an import of a three.js source uses: 'three' for the builds, the addon's path otherwise. */
function specifierFor(source) {
  const match = THREE_SOURCE.exec(source)
  if (!match) throw new Error(`Not a three.js source: ${source}`)
  return match[1].startsWith('build/') ? 'three' : `three/${match[1]}`
}

/** Every name a declaration binds at the top level. */
function declaredNames(statement) {
  const names = []
  const pattern = (node) => {
    if (!node) return
    if (node.type === 'Identifier') names.push(node.name)
    else if (node.type === 'ObjectPattern') node.properties.forEach((p) => pattern(p.type === 'RestElement' ? p.argument : p.value))
    else if (node.type === 'ArrayPattern') node.elements.forEach(pattern)
    else if (node.type === 'RestElement') pattern(node.argument)
    else if (node.type === 'AssignmentPattern') pattern(node.left)
  }
  if (statement.type === 'FunctionDeclaration' || statement.type === 'ClassDeclaration') pattern(statement.id)
  else if (statement.type === 'VariableDeclaration') statement.declarations.forEach((d) => pattern(d.id))
  return names
}

/** `var X = Object.freeze({__proto__: null, Name: local, ...})`: the bundle's namespace object, export name -> local. */
function namespaceOf(statement) {
  if (statement.type !== 'VariableDeclaration' || statement.declarations.length !== 1) return null
  const [declarator] = statement.declarations
  const init = declarator.init
  if (declarator.id.type !== 'Identifier' || init?.type !== 'CallExpression') return null
  const callee = init.callee
  if (callee.type !== 'MemberExpression' || callee.object.name !== 'Object' || callee.property.name !== 'freeze') return null
  const object = init.arguments[0]
  if (object?.type !== 'ObjectExpression') return null
  const members = {}
  let nullProto = false
  for (const property of object.properties) {
    if (property.type !== 'Property' || property.computed) return null
    const key = property.key.type === 'Identifier' ? property.key.name : property.key.value
    if (key === '__proto__') { nullProto = property.value.type === 'Literal' && property.value.value === null; continue }
    if (property.value.type !== 'Identifier') return null
    members[key] = property.value.name
  }
  return nullProto ? { name: declarator.id.name, members } : null
}

/**
 * Derives the spec from the library file and its map. Returns {spec, report}; report holds the checks: the free
 * variables the output has and the input lacks, kept writes to imported bindings, and missing exports.
 */
export async function derive({ esm, map, version } = libraryFiles()) {
  const bytes = fs.readFileSync(esm)
  const code = bytes.toString('utf8')
  const ast = parse(code)
  const trace = new TraceMap(JSON.parse(fs.readFileSync(map, 'utf8')))
  const lines = decodedMappings(trace)
  const sources = trace.sources

  // Attribute each top-level statement: the sources of every mapped segment inside it.
  const attributed = ast.body.map((statement) => {
    const found = new Set()
    const { start, end } = statement.loc
    for (let line = start.line; line <= end.line; line += 1) {
      for (const segment of lines[line - 1] ?? []) {
        if (segment.length < 4) continue
        const column = segment[0]
        if (line === start.line && column < start.column) continue
        if (line === end.line && column >= end.column) continue
        found.add(sources[segment[1]])
      }
    }
    const three = found.size > 0 && [...found].every((source) => THREE_SOURCE.test(source))
    return { statement, sources: found, three }
  })

  // The namespace object: the bundle's own (three's sources hold their own, Curves and Geometries), every member a
  // binding of a three.js statement.
  const threeBindings = new Map()
  for (const entry of attributed) {
    if (!entry.three) continue
    const specifiers = new Set([...entry.sources].map(specifierFor))
    if (specifiers.size !== 1) throw new Error(`A statement at line ${entry.statement.loc.start.line} maps to ${[...specifiers].join(', ')}.`)
    for (const name of declaredNames(entry.statement)) threeBindings.set(name, [...specifiers][0])
  }
  const namespaces = attributed
    .map((entry) => ({ entry, namespace: namespaceOf(entry.statement) }))
    .filter(({ entry, namespace }) => !entry.three && namespace && Object.values(namespace.members).every((local) => threeBindings.has(local)))
  if (namespaces.length !== 1) throw new Error(`Expected one three.js namespace object, found ${namespaces.length}.`)
  const [{ entry: namespaceEntry, namespace }] = namespaces
  namespaceEntry.three = true
  const exportOf = new Map(Object.entries(namespace.members).map(([exported, local]) => [local, exported]))

  // The dropped statements, as runs of consecutive statements, and their line ranges.
  const drop = []
  const droppedSpans = []
  for (let index = 0; index < attributed.length; index += 1) {
    if (!attributed[index].three) continue
    const startIndex = index
    while (index + 1 < attributed.length && attributed[index + 1].three) index += 1
    const first = attributed[startIndex].statement
    const last = attributed[index].statement
    const previous = attributed[startIndex - 1]?.statement
    const next = attributed[index + 1]?.statement
    if (previous && previous.loc.end.line >= first.loc.start.line) throw new Error(`Line ${first.loc.start.line} holds kept code.`)
    if (next && next.loc.start.line <= last.loc.end.line) throw new Error(`Line ${last.loc.end.line} holds kept code.`)
    drop.push([first.loc.start.line, last.loc.end.line])
    droppedSpans.push([first.start, last.end])
  }
  const dropped = (node) => droppedSpans.some(([from, to]) => node.start >= from && node.end <= to)

  // The dropped bindings the kept code still references: imported back.
  const scopes = analyze(ast)
  const moduleScope = scopes.globalScope.childScopes.find((scope) => scope.type === 'module')
  const imports = new Map()
  const writes = []
  let namespaceUsed = false
  for (const variable of moduleScope.variables) {
    const kept = variable.references.filter((reference) => !dropped(reference.identifier))
    if (!kept.length) continue
    if (variable.name === namespace.name) { namespaceUsed = true; continue }
    const specifier = threeBindings.get(variable.name)
    if (!specifier) continue
    if (kept.some((reference) => reference.isWrite())) writes.push(variable.name)
    const exported = specifier === 'three' ? exportOf.get(variable.name) : variable.name.replace(/\$\d+$/, '')
    if (!exported) throw new Error(`The kept code uses ${variable.name}, which three does not export.`)
    if (!imports.has(specifier)) imports.set(specifier, [])
    imports.get(specifier).push([exported, variable.name])
  }
  const byName = (a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : 1)
  const ordered = [...imports.keys()].sort((a, b) => (a === 'three' ? -1 : b === 'three' ? 1 : a < b ? -1 : 1))
  const spec = {
    description: 'The published three-cad-viewer ESM with its inlined three.js taken out: the app\'s three is imported instead, as the shipped @kyumi-ai/cad-engine 0.1.0-rc.1 bundle did. Written by scripts/derive-three-cad-viewer-externals.mjs; applied by vite-plugin.js.',
    library: 'three-cad-viewer',
    version,
    file: 'dist/three-cad-viewer.esm.js',
    input: { sha256: sha256(bytes), lines: code.split('\n').length, topLevelStatements: ast.body.length },
    drop,
    droppedStatements: attributed.filter((entry) => entry.three).length,
    namespace: namespaceUsed ? namespace.name : null,
    imports: Object.fromEntries(ordered.map((specifier) => [specifier, imports.get(specifier).sort(byName)])),
    guard: GUARD,
    sourceMappingURL: 'removed',
  }
  const output = applyExternals(code, { ...spec, output: null })
  spec.output = { sha256: sha256(output), lines: output.split('\n').length }

  // Checks: no free variable the input lacks; every import names an export of the installed three.
  const through = (source) => new Set(analyze(parse(source)).globalScope.through.map((reference) => reference.identifier.name))
  const before = through(code)
  const newFreeVariables = [...through(output)].filter((name) => !before.has(name)).sort()
  // The installed three, as this package resolves it (ESM, as the app's bundler does).
  const missing = []
  for (const [specifier, names] of Object.entries(spec.imports)) {
    const module = await import(specifier)
    for (const [exported] of names) if (!(exported in module)) missing.push(`${specifier}:${exported}`)
  }
  const threeModule = await import('three')
  const namespaceKeys = Object.keys(namespace.members)
  const report = {
    newFreeVariables,
    keptWrites: writes,
    missingExports: missing,
    namedThreeImports: spec.imports.three?.length ?? 0,
    addonImports: Object.keys(spec.imports).filter((specifier) => specifier !== 'three').reduce((n, s) => n + spec.imports[s].length, 0),
    namespaceKeys: namespaceKeys.length,
    namespaceMatchesThree: namespaceKeys.length === Object.keys(threeModule).length && namespaceKeys.every((key) => key in threeModule),
    installedThree: threeModule.REVISION,
  }
  return { spec, report }
}

/** What differs between two specs, as readable lines (empty when they are the same). */
export function specDifferences(expected, actual) {
  const out = []
  const walk = (where, a, b) => {
    if (JSON.stringify(a) === JSON.stringify(b)) return
    if (a && b && typeof a === 'object' && typeof b === 'object') {
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) walk(`${where}.${key}`, a[key], b[key])
      return
    }
    out.push(`${where}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`)
  }
  walk('spec', expected, actual)
  return out
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { spec, report } = await derive()
    const problems = [
      ...report.newFreeVariables.map((name) => `new free variable: ${name}`),
      ...report.keptWrites.map((name) => `the kept code writes the import ${name}`),
      ...report.missingExports.map((name) => `not exported by the installed three: ${name}`),
    ]
    console.log(JSON.stringify(report))
    if (problems.length) throw new Error(problems.join('\n'))
    const text = `${JSON.stringify(spec, null, 2)}\n`
    if (process.argv.includes('--check')) {
      const differences = specDifferences(JSON.parse(fs.readFileSync(SPEC_FILE, 'utf8')), spec)
      if (differences.length) throw new Error(`The committed spec differs:\n${differences.join('\n')}`)
      console.log(`${path.relative(process.cwd(), SPEC_FILE)} matches (output ${spec.output.sha256}).`)
    } else {
      fs.writeFileSync(SPEC_FILE, text)
      console.log(`wrote ${path.relative(process.cwd(), SPEC_FILE)}: drop ${spec.drop.length} ranges, ${spec.droppedStatements} of ${spec.input.topLevelStatements} statements; output ${spec.output.sha256}`)
    }
  } catch (error) {
    console.error(error.message ?? error)
    process.exitCode = 1
  }
}
