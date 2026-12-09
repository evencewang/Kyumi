// Card 02a (KYU-227): a wheel on a pin head or tag reaches the canvas with the source's wheelDelta values, so a trackpad
// pinch over a mark zooms at the same speed as over the model.
import { describe, expect, it } from 'vitest'

import { pinchZoomFactor } from '../src/input-device.js'
import { bindMarkDrag, forwardedWheelEvent } from '../src/marks.js'

// A wheel event with the legacy wheelDelta values set as the browser would (jsdom has no such getters).
function sourceWheel(init, legacy) {
  const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init })
  for (const [key, value] of Object.entries(legacy)) Object.defineProperty(event, key, { value, configurable: true })
  return event
}

function boundMark() {
  const canvas = document.createElement('div')
  const mark = document.createElement('div')
  document.body.append(canvas, mark)
  const received = []
  canvas.addEventListener('wheel', event => received.push(event))
  bindMarkDrag(mark, { canvas: () => canvas })
  return { mark, received }
}

describe('wheel forwarded from a mark', () => {
  it('keeps a pinch step at the source speed', () => {
    const { mark, received } = boundMark()
    const source = sourceWheel({ deltaY: -1.98, ctrlKey: true, clientX: 140, clientY: 90 }, { wheelDeltaY: 120, wheelDeltaX: 0, wheelDelta: 120 })
    mark.dispatchEvent(source)
    expect(source.defaultPrevented).toBe(true)
    expect(received).toHaveLength(1)
    const forwarded = received[0]
    expect(forwarded.wheelDeltaY).toBe(120)
    expect(forwarded.wheelDeltaX).toBe(0)
    expect(forwarded.wheelDelta).toBe(120)
    expect(forwarded.deltaY).toBe(-1.98)
    expect(forwarded.clientX).toBe(140)
    expect(forwarded.clientY).toBe(90)
    expect(forwarded.ctrlKey).toBe(true)
    expect(pinchZoomFactor(forwarded, { engine: 'blink' })).toBe(pinchZoomFactor(source, { engine: 'blink' }))
  })

  it('round-trips a mouse wheel notch', () => {
    const { mark, received } = boundMark()
    const source = sourceWheel({ deltaY: 100, clientX: 10, clientY: 20 }, { wheelDeltaY: -120, wheelDeltaX: 0, wheelDelta: -120 })
    mark.dispatchEvent(source)
    expect(received).toHaveLength(1)
    expect(received[0].deltaY).toBe(100)
    expect(received[0].wheelDeltaY).toBe(-120)
    expect(received[0].wheelDelta).toBe(-120)
    expect(received[0].ctrlKey).toBe(false)
    expect(pinchZoomFactor(received[0], { engine: 'blink' })).toBe(pinchZoomFactor(source, { engine: 'blink' }))
  })

  it('defines the legacy values even where WheelEvent has no getters, read-only', () => {
    const copy = forwardedWheelEvent(sourceWheel({ deltaY: -2 }, { wheelDeltaY: 120, wheelDeltaX: 0, wheelDelta: 120 }))
    for (const key of ['wheelDeltaX', 'wheelDeltaY', 'wheelDelta']) expect(Object.getOwnPropertyDescriptor(copy, key)?.writable).toBe(false)
    expect(copy.wheelDeltaY).toBe(120)
    expect(() => { 'use strict'; copy.wheelDeltaY = 5 }).toThrow(TypeError)
  })

  it('leaves out a value the source does not have as a finite number', () => {
    const copy = forwardedWheelEvent(sourceWheel({ deltaY: -2 }, { wheelDeltaY: Number.NaN }))
    expect(Object.getOwnPropertyDescriptor(copy, 'wheelDeltaY')).toBeUndefined()
    expect(Object.getOwnPropertyDescriptor(copy, 'wheelDeltaX')).toBeUndefined()
  })
})
