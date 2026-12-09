// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { createTicketVerifier } from '../src'
import { readFixture } from './fixtures'

interface Golden {
  publicJwk: JsonWebKey
  kid: string
  token: string
  now: number
}

/** A ticket minted by FastAPI's real PresenceTicketSigner (PyJWT 2.12.1), copied from kyumi-restapi-main. */
const golden = readFixture<Golden>('pyjwt-golden.json')

describe('a ticket minted by FastAPI (PyJWT)', () => {
  it('verifies with the TypeScript verifier', async () => {
    const verifier = createTicketVerifier({
      keys: { [golden.kid]: golden.publicJwk },
      issuer: 'kyumi-api:staging',
      audience: 'kyumi-realtime:staging',
    })
    const verdict = await verifier.verify(golden.token, golden.now)
    expect(verdict.ok).toBe(true)
    if (verdict.ok) {
      expect(verdict.claims.room).toMatch(/^p:[0-9a-f-]{36}$/)
      expect(Number.isInteger(verdict.claims.iat)).toBe(true)
    }
  })
})
