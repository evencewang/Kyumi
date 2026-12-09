// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  cursorHzFor,
  dequantizePercent,
  interestKey,
  LIMITS,
  quantizePercent,
  subprotocolFor,
  TIMING,
  versionFromSubprotocol,
} from '../src'
import { readFixture } from './fixtures'

interface TicketContract {
  header: { alg: string; typ: string }
  claims: { required: string[]; forbidden: string[]; kinds: string[]; caps: string[]; sidPattern: string }
  lease: { defaultSeconds: number; minSeconds: number; maxSeconds: number; renewFraction: number }
  relay: { deadlineGraceSeconds: number; leewaySeconds: { iatNbf: number; exp: number } }
}

describe('shared ticket contract', () => {
  const contract = readFixture<TicketContract>('ticket-contract.json')

  it('matches the relay timing the protocol uses', () => {
    expect(contract.relay.deadlineGraceSeconds).toBe(TIMING.DEADLINE_GRACE_S)
    expect(contract.relay.leewaySeconds).toEqual({ iatNbf: TIMING.LEEWAY_IAT_NBF_S, exp: TIMING.LEEWAY_EXP_S })
    expect(contract.header).toMatchObject({ alg: 'ES256', typ: 'kyumi-room+jwt' })
    expect(contract.lease).toEqual({ defaultSeconds: 300, minSeconds: 30, maxSeconds: 3600, renewFraction: 0.4 })
  })

  it('never counts an honest renewal as too soon', () => {
    const shortestRenewalMs = contract.lease.minSeconds * contract.lease.renewFraction * 1000
    expect(TIMING.REAUTH_MIN_INTERVAL_MS).toBeLessThan(shortestRenewalMs)
  })

  it('is what the fixture tickets carry', () => {
    const tickets = readFixture<{ claims: Record<string, unknown> }>('tickets.json')
    expect(Object.keys(tickets.claims).sort()).toEqual([...contract.claims.required].sort())
    for (const forbidden of contract.claims.forbidden) expect(tickets.claims).not.toHaveProperty(forbidden)
    expect(String(tickets.claims.sid)).toMatch(new RegExp(contract.claims.sidPattern))
  })
})

describe('protocol helpers', () => {
  it('quantizes sheet percentages to 0..10000 and back', () => {
    expect(quantizePercent(0)).toBe(0)
    expect(quantizePercent(100)).toBe(10_000)
    expect(quantizePercent(41.234)).toBe(4123)
    expect(quantizePercent(-5)).toBe(0)
    expect(quantizePercent(Number.NaN)).toBe(0)
    expect(dequantizePercent(4123)).toBeCloseTo(41.23, 5)
  })

  it('routes cursors by file version and surface, case-insensitively', () => {
    expect(interestKey('fv-1', '2d')).toBe('fv-1|2d')
    expect(interestKey('FV-1', '2d')).toBe('fv-1|2d')
    expect(interestKey('fv-1', '3d')).not.toBe(interestKey('fv-1', '2d'))
  })

  it('lowers the cursor rate as more people send on one location', () => {
    expect(cursorHzFor(1)).toBe(15)
    expect(cursorHzFor(20)).toBe(15)
    expect(cursorHzFor(30)).toBe(10)
    expect(cursorHzFor(50)).toBe(6)
    expect(cursorHzFor(301)).toBe(1)
    expect(cursorHzFor(1000)).toBe(1)
    expect(cursorHzFor(0)).toBe(LIMITS.MAX_CURSOR_HZ)
  })

  it('names and reads the subprotocol', () => {
    expect(subprotocolFor(1)).toBe('kyumi.v1')
    expect(versionFromSubprotocol('kyumi.v1')).toBe(1)
    expect(versionFromSubprotocol('kyumi.v0')).toBeNull()
    expect(versionFromSubprotocol('eyJhbGciOi')).toBeNull()
  })
})
