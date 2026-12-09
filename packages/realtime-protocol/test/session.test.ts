// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  checkRenewal,
  decideReplacement,
  hasCursorCap,
  hasPresenceCaps,
  parseOfferedProtocols,
  type TicketClaims,
} from '../src'

const claims: TicketClaims = {
  iss: 'kyumi-api:test',
  aud: 'kyumi-realtime:test',
  sub: '6f1c2a5e-4d3b-4c2a-9e1f-0a1b2c3d4e5f',
  org: '0b7e9c1d-2f3a-4b5c-8d9e-1f2a3b4c5d6e',
  room: 'p:3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f',
  kind: 'user',
  caps: ['presence', 'cursor'],
  sid: 'AbCdEfGhIjKlMnOpQrStUv',
  jti: 'a',
  iat: 1000,
  nbf: 1000,
  exp: 1300,
}

describe('parseOfferedProtocols', () => {
  it('reads the version and the ticket', () => {
    expect(parseOfferedProtocols('kyumi.v1, aa.bb.cc')).toEqual({ ok: true, version: 1, supported: true, ticket: 'aa.bb.cc' })
  })

  it('marks a well-formed unknown version as unsupported', () => {
    expect(parseOfferedProtocols('kyumi.v7, aa.bb.cc')).toEqual({ ok: true, version: 7, supported: false, ticket: 'aa.bb.cc' })
  })

  it.each([null, '', 'kyumi.v1', 'aa.bb.cc, kyumi.v1', 'kyumi.v1, a, b', 'chat, aa.bb.cc'])('refuses %j', (header) => {
    expect(parseOfferedProtocols(header)).toEqual({ ok: false })
  })
})

describe('checkRenewal', () => {
  const deadline = (claims.exp + 5) * 1000

  it('extends the deadline for the same room, org, user and tab', () => {
    const next = { ...claims, iat: 1120, nbf: 1120, exp: 1420, jti: 'b' }
    expect(checkRenewal(claims, deadline, next)).toEqual({ ok: true, deadlineMs: 1425_000 })
  })

  it('never moves the deadline back', () => {
    const next = { ...claims, exp: 1200 }
    expect(checkRenewal(claims, deadline, next)).toEqual({ ok: true, deadlineMs: deadline })
  })

  it.each([
    ['room', { room: 'p:99999999-9999-4999-8999-999999999999' }],
    ['org', { org: '11111111-1111-4111-8111-111111111111' }],
    ['user', { sub: '22222222-2222-4222-8222-222222222222' }],
    ['tab', { sid: 'ZZZZZZZZZZZZZZZZZZZZZZ' }],
  ])('rejects a renewal for another %s', (_label, change) => {
    expect(checkRenewal(claims, deadline, { ...claims, ...change, iat: 1100 })).toEqual({ ok: false, reason: 'mismatch' })
  })

  it('refuses an older ticket', () => {
    expect(checkRenewal(claims, deadline, { ...claims, iat: 999 })).toEqual({ ok: false, reason: 'stale' })
  })
})

describe('decideReplacement', () => {
  it('lets the same or a newer ticket take over, and refuses an older one', () => {
    expect(decideReplacement(1000, 1000)).toBe('replace')
    expect(decideReplacement(1000, 1001)).toBe('replace')
    expect(decideReplacement(1000, 999)).toBe('refuse')
  })
})

describe('capabilities', () => {
  it('needs presence to join and cursor to point', () => {
    expect(hasPresenceCaps(claims)).toBe(true)
    expect(hasCursorCap({ ...claims, caps: ['presence'] })).toBe(false)
    expect(hasPresenceCaps({ ...claims, caps: [] })).toBe(false)
  })
})
