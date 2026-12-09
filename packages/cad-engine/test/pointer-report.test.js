// add-live-presence task 6.1 (design D12; spec live-cursors "The 3D viewer reports where the pointer is on the model"):
// the `pointer` event's report and its pacing, pure (pointer-report.js), with a hand-run frame queue.
import { describe, expect, it, vi } from 'vitest'

import { BACKGROUND_GRACE_MS, createPointerReporter, pointerReport, samePointerReport } from '../src/pointer-report.js'

const faceHit = (point = [10.00049, 20.0004, 30], index = 2) => ({ entity: { partId: '/model/solid-1', kind: 'face', index }, point })
// A part moved 40 mm along z by explode: its own frame is the model frame shifted back.
const exploded = {
  toLocal: (point) => [point[0], point[1], point[2] - 40],
  toModel: (point) => [point[0], point[1], point[2] - 40],
}

/** Frames run only when the test says, so "one per frame" is counted exactly. */
function frames() {
  const queue = new Map()
  let next = 1
  return {
    frame: vi.fn((callback) => { const id = next++; queue.set(id, callback); return id }),
    cancelFrame: vi.fn((id) => { queue.delete(id) }),
    get pending() { return queue.size },
    run() {
      const due = [...queue.values()]
      queue.clear()
      for (const callback of due) callback()
    },
  }
}

describe('the report (pointerReport)', () => {
  it('names the part, the entity, the point in the part frame and the model frame, and the generation', () => {
    expect(pointerReport({ hit: faceHit([65, 5, 45]), generation: 'gen-1', frame: exploded })).toEqual({
      partId: '/model/solid-1', entity: { kind: 'face', index: 2 }, pointLocalMm: [65, 5, 5], pointMm: [65, 5, 5], generation: 'gen-1',
    })
  })

  it('rounds to the micrometre', () => {
    expect(pointerReport({ hit: faceHit(), generation: 'gen-1' }).pointMm).toEqual([10, 20, 30])
  })

  it('carries the model point only while a view is on screen', () => {
    expect(pointerReport({ hit: faceHit([65, 5, 45]), generation: 'gen-1', viewing: true, frame: exploded })).toEqual({
      partId: null, entity: null, pointLocalMm: null, pointMm: [65, 5, 5], generation: null,
    })
  })

  it('is null with nothing under the pointer or no finite point', () => {
    expect(pointerReport({ hit: null })).toBeNull()
    expect(pointerReport({ hit: faceHit(null) })).toBeNull()
    expect(pointerReport({ hit: faceHit([1, Number.NaN, 2]) })).toBeNull()
  })

  it('compares reports by what they say', () => {
    const a = pointerReport({ hit: faceHit(), generation: 'g' })
    expect(samePointerReport(a, pointerReport({ hit: faceHit(), generation: 'g' }))).toBe(true)
    expect(samePointerReport(a, pointerReport({ hit: faceHit([10, 20, 31]), generation: 'g' }))).toBe(false)
    expect(samePointerReport(a, pointerReport({ hit: faceHit(undefined, 3), generation: 'g' }))).toBe(false)
    expect(samePointerReport(a, null)).toBe(false)
    expect(samePointerReport(null, null)).toBe(true)
  })
})

describe('the pacing (createPointerReporter)', () => {
  function reporter({ quiet = () => false } = {}) {
    const clock = frames()
    let current = pointerReport({ hit: faceHit(), generation: 'g' })
    const read = vi.fn(() => current)
    const emit = vi.fn()
    const paced = createPointerReporter({ frame: clock.frame, cancelFrame: clock.cancelFrame, quiet, read, emit })
    return { clock, read, emit, paced, set: (report) => { current = report } }
  }

  it('schedules and reads nothing while no host listens', () => {
    const { clock, read, emit, paced } = reporter()
    paced.schedule()
    paced.schedule()
    expect(clock.frame).not.toHaveBeenCalled()
    clock.run()
    expect(read).not.toHaveBeenCalled()
    expect(emit).not.toHaveBeenCalled()
  })

  it('reads and reports at most once a frame, however often it is asked', () => {
    const { clock, read, emit, paced, set } = reporter()
    paced.setActive(true)
    paced.schedule()
    paced.schedule()
    set(pointerReport({ hit: faceHit([1, 2, 3]), generation: 'g' }))
    paced.schedule()
    expect(clock.frame).toHaveBeenCalledTimes(1)
    clock.run()
    expect(read).toHaveBeenCalledTimes(1)
    expect(emit).toHaveBeenCalledTimes(1)
    expect(emit.mock.calls[0][0].pointMm).toEqual([1, 2, 3])
  })

  it('stays quiet while a button is held or the camera moves, then reports once where the pointer is', () => {
    let moving = true
    const { clock, read, emit, paced, set } = reporter({ quiet: () => moving })
    paced.setActive(true)
    paced.schedule()
    for (let frame = 0; frame < 5; frame += 1) {
      set(pointerReport({ hit: faceHit([frame, 0, 0]), generation: 'g' }))
      clock.run()
    }
    expect(read).not.toHaveBeenCalled()
    expect(emit).not.toHaveBeenCalled()
    // The quiet keeps one frame waiting, so its end needs no event of its own.
    expect(clock.pending).toBe(1)
    moving = false
    clock.run()
    expect(read).toHaveBeenCalledTimes(1)
    expect(emit).toHaveBeenCalledTimes(1)
    expect(emit.mock.calls[0][0].pointMm).toEqual([4, 0, 0])
    expect(clock.pending).toBe(0)
  })

  it('reports one null when the pointer leaves, and nothing again until it changes', () => {
    const { clock, emit, paced, set } = reporter()
    paced.setActive(true)
    paced.schedule()
    clock.run()
    set(null)
    paced.schedule()
    clock.run()
    paced.schedule()
    clock.run()
    expect(emit.mock.calls.map(([report]) => report === null)).toEqual([false, true])
  })

  it('sends nothing for a frame that reads the same report again', () => {
    const { clock, emit, paced } = reporter()
    paced.setActive(true)
    paced.schedule()
    clock.run()
    paced.schedule()
    clock.run()
    expect(emit).toHaveBeenCalledTimes(1)
  })

  it('drops a waiting frame when the last host stops listening, and starts again from nothing', () => {
    const { clock, emit, paced } = reporter()
    paced.setActive(true)
    paced.schedule()
    paced.setActive(false)
    expect(clock.cancelFrame).toHaveBeenCalledTimes(1)
    clock.run()
    expect(emit).not.toHaveBeenCalled()
    paced.setActive(true)
    paced.schedule()
    clock.run()
    expect(emit).toHaveBeenCalledTimes(1)
  })

  it('reports a failed read once and reads it as off the model', () => {
    const clock = frames()
    const report = vi.fn()
    const emit = vi.fn()
    let calls = 0
    const paced = createPointerReporter({ frame: clock.frame, cancelFrame: clock.cancelFrame, report, emit,
      read: () => { calls += 1; if (calls > 1) throw new Error('lost'); return pointerReport({ hit: faceHit(), generation: 'g' }) } })
    paced.setActive(true)
    for (let index = 0; index < 3; index += 1) { paced.schedule(); clock.run() }
    expect(report).toHaveBeenCalledTimes(1)
    expect(emit.mock.calls.map(([value]) => value === null)).toEqual([false, true])
  })
})

describe('the background between parts (BACKGROUND_GRACE_MS)', () => {
  function graced() {
    const clock = frames()
    const timers = new Map()
    let nextTimer = 1
    let current = pointerReport({ hit: faceHit(), generation: 'g' })
    let onCanvas = true
    const emit = vi.fn()
    const paced = createPointerReporter({ frame: clock.frame, cancelFrame: clock.cancelFrame, read: () => current, emit,
      overCanvas: () => onCanvas,
      setTimer: (fn, ms) => { const id = nextTimer++; timers.set(id, { fn, ms }); return id },
      clearTimer: (id) => { timers.delete(id) } })
    paced.setActive(true)
    paced.schedule()
    clock.run()
    return {
      clock, emit, paced, timers,
      set: (report) => { current = report },
      leaveCanvas: () => { onCanvas = false },
      expire: () => { const due = [...timers.values()]; timers.clear(); for (const { fn } of due) fn() },
    }
  }

  it('says the pointer left only once it has stayed over the background for the grace', () => {
    const view = graced()
    view.set(null)
    view.paced.schedule()
    view.clock.run()
    expect(view.emit).toHaveBeenCalledTimes(1)
    expect([...view.timers.values()].map(({ ms }) => ms)).toEqual([BACKGROUND_GRACE_MS])
    // More frames over the background start no second wait.
    view.paced.schedule()
    view.clock.run()
    expect(view.timers.size).toBe(1)
    view.expire()
    view.clock.run()
    expect(view.emit.mock.calls.map(([report]) => report === null)).toEqual([false, true])
  })

  it('keeps the pointer when it reaches a part again within the grace', () => {
    const view = graced()
    view.set(null)
    view.paced.schedule()
    view.clock.run()
    view.set(pointerReport({ hit: faceHit([9, 9, 9]), generation: 'g' }))
    view.paced.schedule()
    view.clock.run()
    expect(view.timers.size).toBe(0)
    expect(view.emit.mock.calls.map(([report]) => report?.pointMm ?? null)).toEqual([[10, 20, 30], [9, 9, 9]])
  })

  it('says it at once when the pointer leaves the canvas or moves onto a control', () => {
    const view = graced()
    view.set(null)
    view.leaveCanvas()
    view.paced.schedule()
    view.clock.run()
    expect(view.emit.mock.calls.at(-1)[0]).toBeNull()
    expect(view.timers.size).toBe(0)
  })
})
