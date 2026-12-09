// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { CLOSE, closeCodeForTicketFailure, createTicketVerifier, deadlineMsFor, type TicketFailure } from '../src'
import { readFixture } from './fixtures'

interface TicketFixtures {
  issuer: string
  audience: string
  now: number
  keys: Record<string, JsonWebKey>
  cases: { name: string; token: string; expect: 'ok' | 'rejected' | 'expired'; reason?: TicketFailure; caps?: string[] }[]
}

const fixtures = readFixture<TicketFixtures>('tickets.json')
const verifier = createTicketVerifier({
  keys: fixtures.keys, issuer: fixtures.issuer, audience: fixtures.audience, allowTestKeys: true,
})

describe('createTicketVerifier', () => {
  it.each(fixtures.cases)('$name: $expect', async ({ token, expect: outcome, reason, caps }) => {
    const verdict = await verifier.verify(token, fixtures.now)
    if (outcome === 'ok') {
      expect(verdict.ok).toBe(true)
      if (verdict.ok && caps) expect(verdict.claims.caps).toEqual(caps)
      return
    }
    expect(verdict).toEqual({ ok: false, reason })
    if (!verdict.ok) {
      const code = closeCodeForTicketFailure(verdict.reason)
      expect(code).toBe(outcome === 'expired' ? CLOSE.TICKET_EXPIRED : CLOSE.TICKET_REJECTED)
    }
  })

  it('refuses the test key id by default (a deployed relay)', async () => {
    const deployed = createTicketVerifier({ keys: fixtures.keys, issuer: fixtures.issuer, audience: fixtures.audience })
    const valid = fixtures.cases.find((c) => c.name === 'valid')!
    expect(await deployed.verify(valid.token, fixtures.now)).toEqual({ ok: false, reason: 'unknown_key' })
  })

  it('treats a ticket for another environment as rejected, not expired', async () => {
    const production = createTicketVerifier({
      keys: fixtures.keys, issuer: 'kyumi-api:production', audience: 'kyumi-realtime:production', allowTestKeys: true,
    })
    const valid = fixtures.cases.find((c) => c.name === 'valid')!
    const verdict = await production.verify(valid.token, fixtures.now)
    expect(verdict.ok).toBe(false)
    if (!verdict.ok) expect(closeCodeForTicketFailure(verdict.reason)).toBe(CLOSE.TICKET_REJECTED)
  })

  it('grants a deadline five seconds after expiry', async () => {
    const valid = fixtures.cases.find((c) => c.name === 'valid')!
    const verdict = await verifier.verify(valid.token, fixtures.now)
    if (!verdict.ok) throw new Error('expected a valid ticket')
    expect(deadlineMsFor(verdict.claims)).toBe((verdict.claims.exp + 5) * 1000)
  })

  it('returns the typed claims of a valid ticket with no personal text', async () => {
    const valid = fixtures.cases.find((c) => c.name === 'valid')!
    const verdict = await verifier.verify(valid.token, fixtures.now)
    if (!verdict.ok) throw new Error('expected a valid ticket')
    expect(Object.keys(verdict.claims).sort()).toEqual(
      ['aud', 'caps', 'exp', 'iat', 'iss', 'jti', 'kind', 'nbf', 'org', 'room', 'sid', 'sub'],
    )
    expect(verdict.kid).toBe('test-1')
  })
})
