// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { encodeFrame, LIMITS, parseClientFrame, parseServerFrame } from '../src'
import { readFixture } from './fixtures'

interface FrameFixtures {
  valid: { name: string; raw: string; frame: unknown }[]
  ignored: { name: string; raw: string }[]
  invalid: { name: string; raw: string; reason: string }[]
}

const fixtures = readFixture<FrameFixtures>('frames.json')

describe('parseClientFrame', () => {
  it.each(fixtures.valid)('accepts $name and keeps only known fields', ({ raw, frame }) => {
    expect(parseClientFrame(raw)).toEqual({ kind: 'frame', frame })
  })

  it.each(fixtures.ignored)('ignores $name without a strike', ({ raw }) => {
    expect(parseClientFrame(raw)).toEqual({ kind: 'ignored' })
  })

  it.each(fixtures.invalid)('rejects $name as $reason', ({ raw, reason }) => {
    expect(parseClientFrame(raw)).toEqual({ kind: 'invalid', reason })
  })

  it('rejects a frame over 4 KB before parsing it', () => {
    const raw = JSON.stringify({ v: 1, t: 'hb', pad: 'x'.repeat(LIMITS.MAX_FRAME_BYTES) })
    expect(parseClientFrame(raw)).toEqual({ kind: 'invalid', reason: 'too_big' })
  })

  it('accepts exactly 4096 bytes and refuses 4097', () => {
    const base = JSON.stringify({ v: 1, t: 'hb', pad: '' })
    const exact = JSON.stringify({ v: 1, t: 'hb', pad: 'x'.repeat(LIMITS.MAX_FRAME_BYTES - base.length) })
    expect(exact.length).toBe(LIMITS.MAX_FRAME_BYTES)
    expect(parseClientFrame(exact)).toEqual({ kind: 'frame', frame: { v: 1, t: 'hb' } })
    expect(parseClientFrame(exact.replace('"pad":"', '"pad":"x'))).toEqual({ kind: 'invalid', reason: 'too_big' })
  })

  it('refuses a 10 KB frame (spec: oversized frame)', () => {
    expect(parseClientFrame('x'.repeat(10 * 1024))).toEqual({ kind: 'invalid', reason: 'too_big' })
  })

  it('refuses a frame of another version than the connection negotiated', () => {
    expect(parseClientFrame('{"v":1,"t":"hb"}', 1)).toEqual({ kind: 'frame', frame: { v: 1, t: 'hb' } })
    expect(parseClientFrame('{"v":1,"t":"hb"}', 2)).toEqual({ kind: 'invalid', reason: 'unsupported_version' })
  })

  it('counts multi-byte characters against the 4 KB limit', () => {
    const raw = JSON.stringify({ v: 1, t: 'hb', pad: 'é'.repeat(2100) })
    expect(raw.length).toBeLessThan(LIMITS.MAX_FRAME_BYTES)
    expect(parseClientFrame(raw)).toEqual({ kind: 'invalid', reason: 'too_big' })
  })

  it('round-trips every valid frame through encodeFrame', () => {
    for (const { raw } of fixtures.valid) {
      const parsed = parseClientFrame(raw)
      if (parsed.kind !== 'frame') throw new Error('expected a frame')
      expect(parseClientFrame(encodeFrame(parsed.frame))).toEqual(parsed)
    }
  })
})

describe('parseServerFrame', () => {
  const uid = '6f1c2a5e-4d3b-4c2a-9e1f-0a1b2c3d4e5f'
  const loc = { file: '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d', fv: '9f8e7d6c-5b4a-4c3d-9e2f-1a0b9c8d7e6f', surf: '2d', page: 1 }

  it('reads a welcome and skips peers it cannot use', () => {
    const raw = JSON.stringify({
      v: 1,
      t: 'welcome',
      self: { conn: 'c1', uid },
      peers: [{ conn: 'c2', uid, loc, st: 'active', cursors: true }, { conn: 'bad conn!', uid, loc, st: 'active' }],
      limits: { cursorHz: 15, cursorsEnabled: true },
    })
    expect(parseServerFrame(raw)).toEqual({
      v: 1,
      t: 'welcome',
      self: { conn: 'c1', uid },
      peers: [{ conn: 'c2', uid, loc, st: 'active', cursors: true }],
      limits: { cursorHz: 15, cursorsEnabled: true },
    })
  })

  it('reads cursor, presence and limits frames', () => {
    const c = { surf: '2d', fv: loc.fv, pg: 1, x: 1, y: 2 }
    expect(parseServerFrame(JSON.stringify({ v: 1, t: 'cursor', conn: 'c2', uid, c }))).toEqual({ v: 1, t: 'cursor', conn: 'c2', uid, c })
    expect(parseServerFrame(JSON.stringify({ v: 1, t: 'presence.update', conn: 'c2', uid, st: 'idle' }))).toEqual({
      v: 1, t: 'presence.update', conn: 'c2', uid, st: 'idle',
    })
    expect(parseServerFrame(JSON.stringify({ v: 1, t: 'presence.leave', conn: 'c2', uid }))).toEqual({ v: 1, t: 'presence.leave', conn: 'c2', uid })
    expect(parseServerFrame(JSON.stringify({ v: 1, t: 'limits', cursorHz: 6 }))).toEqual({ v: 1, t: 'limits', cursorHz: 6 })
  })

  it('reads presence.join and error frames, and refuses out-of-range limits', () => {
    const peer = { conn: 'c3', uid, loc, st: 'away', cursors: false }
    expect(parseServerFrame(JSON.stringify({ v: 1, t: 'presence.join', peer }))).toEqual({ v: 1, t: 'presence.join', peer })
    expect(parseServerFrame(JSON.stringify({ v: 1, t: 'error', code: 'rate_limited' }))).toEqual({ v: 1, t: 'error', code: 'rate_limited' })
    expect(parseServerFrame(JSON.stringify({ v: 1, t: 'limits', cursorHz: 0 }))).toBeNull()
    expect(parseServerFrame(JSON.stringify({ v: 1, t: 'limits', cursorHz: 61 }))).toBeNull()
  })

  it('returns null for unknown or broken frames', () => {
    expect(parseServerFrame('nope')).toBeNull()
    expect(parseServerFrame(JSON.stringify({ v: 1, t: 'sketch' }))).toBeNull()
    expect(parseServerFrame(JSON.stringify({ v: 1, t: 'cursor', conn: 'c2', uid: 'x', c: null }))).toBeNull()
  })
})
