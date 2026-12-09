// The converter's own view display (attach-cad-index-after-view task 6.6; contracts Part C, C2 and C5). The engine's
// tests make their views with support/view-display.js (viewDisplay): the build's final display with the index fields
// nulled. kyumi-restapi-main's converter writes the real one (convert(view_path=...), convert-cad-view-before-index), and
// two files of one conversion of box-mm.step are kept here (fixtures/PROVENANCE.md): box-mm.view.kcb, its view display,
// and box-mm.final.kcb, its final display. This file pins that the helper's rule is the converter's: both decode to the
// same payload, and the engine attaches the one to the other.
//
// The harness's own box (fixtures/box-mm.kcb) is an earlier build of the same source file, with another bundle id, so it
// is not this view's final display: the comparison needs the pair.
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { decodeDisplay } from '../src/display-format.js'
import { checkIndex, copyIndex } from '../src/index-attach.js'
import { BOX_DIGEST, settle } from './support/indexing.js'
import { modelState, mountViewer, until } from './support/mount.js'
import { BOX_BUNDLE, BOX_PART } from './support/pick-window.js'
import { createServiceSpies, displayResponse, fixtureBytes, loadRequest } from './support/services.js'
import { callsTo } from './support/three-cad-viewer-stand-in.js'
import { viewDisplay } from './support/view-display.js'

vi.mock('three-cad-viewer', () => import('./support/three-cad-viewer-stand-in.js'))

// fixtures/PROVENANCE.md: the conversion's bundle id, and each file's sha256.
const PAIR_BUNDLE = '238f3d66de85ac9437ab58e37794cb6d5bb92fe10624daa9c03a69106d5a6d04'
const VIEW_SHA256 = '42b33fe876eaa46e3a653301ceca10bb4cd9ba767b6212d69b8faea884437240'
const FINAL_SHA256 = '914a7f71c810c3b8634bb924deb2738f9d9185eee45eae3b319f701ad688b566'

const converterView = () => fixtureBytes('box-mm.view')
const finalDisplay = () => fixtureBytes('box-mm.final')
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
// A display file's bytes in this realm's ArrayBuffer (decodeDisplay checks `instanceof ArrayBuffer`).
const bufferOf = (bytes) => { const buffer = new ArrayBuffer(bytes.byteLength); new Uint8Array(buffer).set(bytes); return buffer }
const decode = (bytes, options) => decodeDisplay(bufferOf(bytes), options)
// A payload as plain data: typed arrays as their type and bytes, so two payloads compare field by field.
const plain = (value) => {
  if (ArrayBuffer.isView(value)) return { type: value.constructor.name, bytes: Array.from(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)) }
  if (Array.isArray(value)) return value.map(plain)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, plain(item)]))
  return value
}
// Every object's keys in order, by path: the same fields in the same order, not only the same values.
const keyOrder = (value, path = '', out = {}) => {
  if (!value || typeof value !== 'object' || ArrayBuffer.isView(value)) return out
  if (!Array.isArray(value)) out[path] = Object.keys(value)
  for (const [key, item] of Object.entries(value)) keyOrder(item, `${path}/${key}`, out)
  return out
}
const indexFields = (payload) => payload.shapes.parts.map((part) => [part.id, part.geometryClass, part.capEligible, part.topologyDigest])

let mounted = null
afterEach(async () => {
  // A model's own follow-up work (its face tools' capability answer) runs before the viewer goes.
  if (mounted) await settle(60)
  mounted?.unmount()
  mounted = null
})

describe('the converter\'s own view display of box-mm.step (task 6.6; fixtures/PROVENANCE.md)', () => {
  it('the two fixtures are the recorded files of one conversion', () => {
    expect([converterView().byteLength, sha256(converterView())]).toEqual([3760, VIEW_SHA256])
    expect([finalDisplay().byteLength, sha256(finalDisplay())]).toEqual([5040, FINAL_SHA256])
    const view = decode(converterView())
    const final = decode(finalDisplay())
    expect([view.bundleId, view.generation]).toEqual([PAIR_BUNDLE, PAIR_BUNDLE])
    expect([final.bundleId, final.generation]).toEqual([PAIR_BUNDLE, PAIR_BUNDLE])
    expect(final.contract.sourceDigest).toBe(decode(fixtureBytes()).contract.sourceDigest)
    // Another build than the harness's box: the same source file, another converter version, so another bundle id.
    expect(PAIR_BUNDLE).not.toBe(BOX_BUNDLE)
  })

  it('is a view (C2): every index field null, the drawing and every other field the final display\'s', () => {
    const view = decode(converterView())
    const final = decode(finalDisplay())
    expect(indexFields(view)).toEqual([[BOX_PART, null, null, null]])
    expect(view.snapGeometry).toEqual({ [BOX_PART]: null })
    expect(view.validation).toBeNull()
    expect(indexFields(final)).toEqual([[BOX_PART, 'closed-solid', true, BOX_DIGEST]])
    expect(final.validation).toEqual({ isValid: true })
    // What the view pass knows of the skipped geometry: every entry of the final list but the snap ones, in order.
    expect(view.skippedGeometry).toEqual(final.skippedGeometry.filter((entry) => entry?.kind !== 'snapGeometry'))
    // Every other field is equal, the drawn arrays byte for byte.
    const rest = (payload) => plain({ ...payload, validation: null, snapGeometry: null, skippedGeometry: null,
      shapes: { ...payload.shapes, parts: payload.shapes.parts.map((part) => ({ ...part, geometryClass: null, capEligible: null, topologyDigest: null })) } })
    expect(rest(view)).toStrictEqual(rest(final))
  })

  it('and the helper\'s view of the same conversion\'s final display decode to the same payload', () => {
    const helperView = viewDisplay(finalDisplay())
    // The files differ (the helper keeps the final file's buffers, the snap data's too, unreferenced); the payloads do not.
    expect(helperView.byteLength).toBeGreaterThan(converterView().byteLength)
    expect(plain(decode(helperView))).toStrictEqual(plain(decode(converterView())))
    expect(keyOrder(decode(helperView))).toStrictEqual(keyOrder(decode(converterView())))
    // The same with no drawing work (what the attach's own decode reads).
    expect(plain(decode(helperView, { drawing: false }))).toStrictEqual(plain(decode(converterView(), { drawing: false })))
  })

  it('the attach\'s identity check accepts the pair, and the copy gives the view the final display\'s index', () => {
    const view = decode(converterView())
    const index = decode(finalDisplay(), { drawing: false })
    expect(() => checkIndex(view, index)).not.toThrow()
    copyIndex(view, index)
    expect(plain(view)).toStrictEqual(plain(decode(finalDisplay())))
    // And it refuses the harness's box, another build of the same file.
    expect(() => checkIndex(decode(converterView()), decode(fixtureBytes(), { drawing: false }))).toThrow(expect.objectContaining({ name: 'IndexMismatch' }))
  })

  it('the viewer draws the converter\'s view and attaches its final display: viewing, then ready, one scene build', async () => {
    const services = createServiceSpies({ model: { load: vi.fn(async () => displayResponse(converterView())) } })
    mounted = mountViewer({ services })
    const { viewer } = mounted
    await viewer.ready
    await viewer.load(loadRequest({ bundleId: PAIR_BUNDLE, indexing: true }))
    await until(() => modelState(mounted.events) === 'viewing', { what: 'the view' })
    await settle(60)
    expect(viewer.test.indexing).toBe('running')
    expect(indexFields(viewer.test.payload)).toEqual([[BOX_PART, null, null, null]])
    await expect(viewer.commands.model.attachIndex({ bundleId: PAIR_BUNDLE, fetch: async () => displayResponse(finalDisplay()) })).resolves.toBeUndefined()
    expect(mounted.events).toEqual([
      { state: 'loading', name: 'box-mm.step' },
      { state: 'viewing', name: 'box-mm.step', bundleId: PAIR_BUNDLE },
      { state: 'ready', name: 'box-mm.step', bundleId: PAIR_BUNDLE },
    ])
    expect(callsTo('Viewer.render')).toHaveLength(1)
    expect(viewer.test.indexing).toBeNull()
    expect(indexFields(viewer.test.payload)).toEqual([[BOX_PART, 'closed-solid', true, BOX_DIGEST]])
    expect(viewer.test.payload.validation).toEqual({ isValid: true })
    expect(viewer.test.payload.snapGeometry[BOX_PART].edgeMidpoints).toBeInstanceOf(Float64Array)
    expect(mounted.errors).toEqual([])
  })
})
