// Delivery and validation of the deviation sidecar on the load path (use-measured-pick-window design Decision 3, task
// 3.3): `LoadRequest.deviation` is fetched beside the display under the load's signal, read to at most 1 MiB, checked
// against the decoded model and applied only when valid and in by the time the model is shown. Anything else keeps the
// floors, with one console line and nothing shown to the person.
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { checkDeviationSidecar, DEVIATION_ALGORITHM, DEVIATION_MAX_BYTES, DEVIATION_MAX_MM } from '../src/deviation-sidecar.js'
import { NON_ANALYTIC_TOLERANCE_MM } from '../src/pin-model.js'
import { modelState, mountViewer, until } from './support/mount.js'
import { BOX_BUNDLE, BOX_PART, BSPLINE, boxBytesWithFaceTypes, boxSidecar, PLANE } from './support/pick-window.js'
import { createServiceSpies, deferred, displayResponse, loadRequest } from './support/services.js'

vi.mock('three-cad-viewer', () => import('./support/three-cad-viewer-stand-in.js'))

const settle = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const json = (value, init = {}) => new Response(typeof value === 'string' ? value : JSON.stringify(value),
  { ...init, headers: { 'content-type': 'application/json', ...init.headers } })
// Faces 0 and 1 of the box are B-spline faces; the valid sidecar measures face 1 at 0.3 mm.
const FACE_TYPES = [BSPLINE, BSPLINE, PLANE, PLANE, PLANE, PLANE]
const VALID = () => boxSidecar([[0, 0.02], [1, 0.3]])

let mounted = null
afterEach(() => {
  mounted?.unmount()
  mounted = null
})
// Unmounts the viewer once the model's own follow-up work (its face tools, capabilities) has run, before the next mount.
async function unmountNow() {
  await settle(60)
  mounted.unmount()
  mounted = null
}

/**
 * Mounts the viewer and loads the retyped box with `deviation` on the request (a sidecar's {fetch}, or none). The display
 * takes `displayMs` (a real one is megabytes, the sidecar kilobytes). Returns the test handle, the console.warn lines and
 * the notice line.
 */
async function loadBox(deviation, { displayMs = 40, request = {} } = {}) {
  const warns = []
  vi.spyOn(console, 'warn').mockImplementation((...args) => { warns.push(args.join(' ')) })
  const bytes = boxBytesWithFaceTypes(FACE_TYPES)
  const services = createServiceSpies({ model: { load: vi.fn(async () => { await settle(displayMs); return displayResponse(bytes) }) } })
  mounted = mountViewer({ services })
  await mounted.viewer.ready
  await mounted.viewer.load(loadRequest({ ...(deviation === undefined ? {} : { deviation }), ...request }))
  await until(() => modelState(mounted.events) === 'ready', { what: 'the box' })
  const test = mounted.viewer.test
  return { test, warns, services, notice: test.notice.text, message: test.notice.message?.text ?? null }
}
const sidecarOf = (answer) => ({ fetch: vi.fn(async () => (typeof answer === 'function' ? answer() : answer)) })
const sidecarLines = (warns) => warns.filter((line) => line.includes('deviation sidecar'))

// What the person sees after a load with no sidecar: every other case must show the same.
async function plainNotice() {
  const { notice, message } = await loadBox(null)
  await unmountNow()
  return { notice, message }
}

describe('the viewer applies a sidecar given with the load request (3.3)', () => {
  it('a valid sidecar that is in before the model shows applies: its faces take their measured values', async () => {
    const shown = await plainNotice()
    const deviation = sidecarOf(json(VALID()))
    const { test, warns, notice, message } = await loadBox(deviation)
    expect(test.faceToleranceMm(BOX_PART, 1)).toBe(0.3)
    expect(test.faceToleranceMm(BOX_PART, 0)).toBe(0.05)
    expect(test.faceToleranceMm(BOX_PART, 2)).toBe(0.05)
    expect(test.partCapToleranceMm(BOX_PART)).toBe(0.3)
    // Fetched once, under a signal of its own that the load's signal stops.
    expect(deviation.fetch).toHaveBeenCalledOnce()
    expect(deviation.fetch.mock.calls[0][0]).toBeInstanceOf(AbortSignal)
    expect(sidecarLines(warns)).toEqual([])
    expect({ notice, message }).toEqual(shown)
    expect(mounted.errors).toEqual([])
  })

  it('a sidecar slower than the display: the model shows without waiting, with the floors for that load', async () => {
    const answer = deferred()
    const deviation = { fetch: vi.fn(() => answer.promise) }
    const { test, warns } = await loadBox(deviation, { displayMs: 0 })
    expect(test.faceToleranceMm(BOX_PART, 1)).toBe(NON_ANALYTIC_TOLERANCE_MM)
    // Dropped: its read is stopped, and an answer after the model showed changes nothing.
    expect(deviation.fetch.mock.calls[0][0].aborted).toBe(true)
    answer.resolve(json(VALID()))
    await settle(30)
    expect(test.faceToleranceMm(BOX_PART, 1)).toBe(NON_ANALYTIC_TOLERANCE_MM)
    expect(sidecarLines(warns)).toHaveLength(1)
    expect(mounted.errors).toEqual([])
  })

  it('no sidecar: half the non-analytic floor on non-analytic faces, 0.05 mm on analytic faces, and nothing logged', async () => {
    for (const deviation of [undefined, null]) {
      const { test, warns } = await loadBox(deviation)
      expect(test.faceToleranceMm(BOX_PART, 0)).toBe(NON_ANALYTIC_TOLERANCE_MM)
      expect(test.faceToleranceMm(BOX_PART, 1)).toBe(NON_ANALYTIC_TOLERANCE_MM)
      expect(test.faceToleranceMm(BOX_PART, 2)).toBe(0.05)
      expect(sidecarLines(warns)).toEqual([])
      await unmountNow()
    }
  })

  it('the table lives with its model: the next load without a sidecar keeps the floors', async () => {
    const { test } = await loadBox(sidecarOf(json(VALID())))
    expect(test.faceToleranceMm(BOX_PART, 1)).toBe(0.3)
    await mounted.viewer.load(loadRequest({ name: 'again.step' }))
    await until(() => mounted.events.filter((event) => event.state === 'ready').length === 2, { what: 'the second model' })
    expect(test.faceToleranceMm(BOX_PART, 1)).toBe(NON_ANALYTIC_TOLERANCE_MM)
  })

  it('a failed fetch and a refused one: the floors, one line, nothing shown, and the link is not read again', async () => {
    const shown = await plainNotice()
    for (const deviation of [
      { fetch: vi.fn(async () => { throw new TypeError('Failed to fetch') }) },
      sidecarOf(new Response('<Error><Code>AccessDenied</Code></Error>', { status: 403 })),
      { fetch: vi.fn(() => { throw new Error('A host fetch that throws') }) },
    ]) {
      const { test, warns, notice, message } = await loadBox(deviation)
      expect(test.faceToleranceMm(BOX_PART, 1)).toBe(NON_ANALYTIC_TOLERANCE_MM)
      expect(deviation.fetch).toHaveBeenCalledOnce()
      expect(sidecarLines(warns)).toHaveLength(1)
      expect({ notice, message }).toEqual(shown)
      expect(mounted.events.map((event) => event.state)).toEqual(['loading', 'ready'])
      expect(mounted.errors).toEqual([])
      await unmountNow()
    }
  })
})

describe('the viewer uses a sidecar only when it is valid for its bundle (3.3)', () => {
  it('the reader\'s size limit, value limit and algorithm name are the shared window contract\'s', () => {
    const { sidecar } = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'window-contract.json'), 'utf8'))
    expect(DEVIATION_MAX_BYTES).toBe(sidecar.maxBytes)
    expect(DEVIATION_MAX_MM).toBe(sidecar.maxDeviationMm)
    expect(DEVIATION_ALGORITHM).toBe(sidecar.algorithm)
    expect(sidecar.file).toBe('deviation.json')
  })

  it('a Content-Length over 1 MiB is refused before the body is read', async () => {
    const body = { read: false }
    const stream = new ReadableStream({ pull(controller) { body.read = true; controller.enqueue(new TextEncoder().encode(JSON.stringify(VALID()))); controller.close() } },
      { highWaterMark: 0 })
    const answer = new Response(stream, { headers: { 'content-type': 'application/json', 'content-length': String(DEVIATION_MAX_BYTES + 1) } })
    const { test, warns } = await loadBox(sidecarOf(answer))
    expect(test.faceToleranceMm(BOX_PART, 1)).toBe(NON_ANALYTIC_TOLERANCE_MM)
    expect(sidecarLines(warns)).toEqual([expect.stringContaining('too_large')])
    expect(body.read).toBe(false)
  })

  it('a body that grows past 1 MiB is stopped there and ignored', async () => {
    const chunk = new TextEncoder().encode(' '.repeat(256 * 1024))
    let sent = 0
    const stream = new ReadableStream({ pull(controller) { sent += chunk.byteLength; controller.enqueue(chunk); if (sent > 4 * DEVIATION_MAX_BYTES) controller.close() } },
      { highWaterMark: 0 })
    const { test, warns } = await loadBox(sidecarOf(new Response(stream, { headers: { 'content-type': 'application/json' } })))
    expect(test.faceToleranceMm(BOX_PART, 1)).toBe(NON_ANALYTIC_TOLERANCE_MM)
    expect(sidecarLines(warns)).toEqual([expect.stringContaining('too_large')])
    expect(sent).toBeLessThan(4 * DEVIATION_MAX_BYTES)
    // Exactly 1 MiB is still read.
    const padded = JSON.stringify(VALID())
    await unmountNow()
    const { test: atLimit } = await loadBox(sidecarOf(json(padded + ' '.repeat(DEVIATION_MAX_BYTES - padded.length))))
    expect(atLimit.faceToleranceMm(BOX_PART, 1)).toBe(0.3)
  })

  const entry = (face, deviationMm, partId = BOX_PART) => ({ partId, face, deviationMm })
  const cases = [
    ['another bundle id', boxSidecar([[1, 0.3]], { bundleId: 'f'.repeat(64) }), 'mismatch'],
    ['another generation', boxSidecar([[1, 0.3]], { generation: 'older-generation' }), 'mismatch'],
    ['an unknown algorithm', boxSidecar([[1, 0.3]], { algorithm: 'kyumi-deviation-v2' }), 'algorithm'],
    ['a missing key', (() => { const { generation: _omitted, ...rest } = boxSidecar([[1, 0.3]]); return rest })(), 'invalid'],
    ['faces that are not a list', boxSidecar([], { faces: {} }), 'invalid'],
    ['an entry missing a key', boxSidecar([], { faces: [{ partId: BOX_PART, face: 1 }] }), 'invalid'],
    ['an unknown part', boxSidecar([], { faces: [entry(1, 0.3), entry(0, 0.1, '/model/solid-9')] }), 'unknown_part'],
    ['a face index out of range', boxSidecar([[1, 0.3], [6, 0.1]]), 'face_range'],
    ['a face index that is not whole', boxSidecar([[1, 0.3], [0.5, 0.1]]), 'face_range'],
    ['a duplicate face', boxSidecar([[1, 0.3], [1, 0.2]]), 'duplicate'],
    ['a value that is not finite', `{"bundleId":"${BOX_BUNDLE}","generation":"${BOX_BUNDLE}","algorithm":"kyumi-deviation-v1","faces":[{"partId":"${BOX_PART}","face":1,"deviationMm":1e999}]}`, 'value'],
    ['a value that is not a number', boxSidecar([], { faces: [entry(1, '0.3')] }), 'value'],
    ['a value above 50 mm', boxSidecar([[1, 50.0001]]), 'value'],
    ['a value below 0 mm', boxSidecar([[0, 0.1], [1, -0.0001]]), 'value'],
    ['an analytic (planar) face', boxSidecar([[1, 0.3], [2, 0.1]]), 'analytic'],
    ['a body that is not JSON', '{"bundleId": ', 'invalid'],
    ['a body that is not an object', '[]', 'invalid'],
  ]

  it.each(cases)('%s: ignored whole, the floors apply, one line and nothing shown', async (_name, body, reason) => {
    const { test, warns } = await loadBox(sidecarOf(json(body)))
    expect(test.faceToleranceMm(BOX_PART, 1)).toBe(NON_ANALYTIC_TOLERANCE_MM)
    expect(test.faceToleranceMm(BOX_PART, 0)).toBe(NON_ANALYTIC_TOLERANCE_MM)
    expect(sidecarLines(warns)).toEqual([expect.stringContaining(`(${reason})`)])
    expect(mounted.events.map((event) => event.state)).toEqual(['loading', 'ready'])
    expect(mounted.errors).toEqual([])
  })

  it('extra keys are ignored, and a sidecar with no measured face is valid (and changes nothing)', () => {
    const payload = { bundleId: BOX_BUNDLE, generation: BOX_BUNDLE,
      shapes: { parts: [{ id: BOX_PART, shape: { face_types: Uint8Array.from(FACE_TYPES) } }] } }
    const extra = { ...boxSidecar([[1, 0.3]]), note: 'kept by a newer writer', faces: [{ ...entry(1, 0.3), samples: 12 }] }
    expect(checkDeviationSidecar(extra, payload)).toMatchObject({ reason: null })
    expect(checkDeviationSidecar(extra, payload).table.get(BOX_PART).get(1)).toBe(0.3)
    expect(checkDeviationSidecar(boxSidecar([]), payload)).toMatchObject({ reason: null })
    expect(checkDeviationSidecar(boxSidecar([]), payload).table.size).toBe(0)
    // A payload with no generation is read as its bundle id's, as every reader does.
    expect(checkDeviationSidecar(boxSidecar([[1, 0.3]]), { ...payload, generation: undefined }).reason).toBeNull()
  })
})
