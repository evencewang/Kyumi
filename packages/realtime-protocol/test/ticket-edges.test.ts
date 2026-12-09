// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { createTicketVerifier } from '../src'

const NOW = 1_800_000_000
const b64 = (bytes: Uint8Array | ArrayBuffer) => Buffer.from(bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes).toString('base64url')
const json = (value: unknown) => b64(Buffer.from(JSON.stringify(value)))

async function setup() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey)
  const keys = { k1: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y } }
  const claims = {
    iss: 'kyumi-api:test', aud: 'kyumi-realtime:test', sub: '6f1c2a5e-4d3b-4c2a-9e1f-0a1b2c3d4e5f',
    org: '0b7e9c1d-2f3a-4b5c-8d9e-1f2a3b4c5d6e', room: 'p:3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f', kind: 'user',
    caps: ['presence', 'cursor'], sid: 'AbCdEfGhIjKlMnOpQrStUv', jti: 'j1', iat: NOW, nbf: NOW, exp: NOW + 300,
  }
  async function sign(payload: unknown, header: Record<string, unknown> = { alg: 'ES256', typ: 'kyumi-room+jwt', kid: 'k1' }) {
    const head = `${json(header)}.${json(payload)}`
    const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, Buffer.from(head))
    return `${head}.${b64(signature)}`
  }
  const verifier = createTicketVerifier({ keys, issuer: 'kyumi-api:test', audience: 'kyumi-realtime:test' })
  return { claims, sign, verifier }
}

describe('ticket verifier edges', () => {
  it('refuses a float iat (FastAPI must send integers)', async () => {
    const { claims, sign, verifier } = await setup()
    expect(await verifier.verify(await sign({ ...claims, iat: NOW + 0.5 }), NOW + 1)).toEqual({ ok: false, reason: 'bad_claims' })
  })

  it.each(['__proto__', 'constructor', 'toString'])('refuses the prototype key id %s', async (kid) => {
    const { claims, sign, verifier } = await setup()
    expect(await verifier.verify(await sign(claims, { alg: 'ES256', typ: 'kyumi-room+jwt', kid }), NOW)).toEqual({ ok: false, reason: 'unknown_key' })
  })

  it('ignores a key embedded in the header', async () => {
    const { claims, verifier } = await setup()
    const attacker = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign'])
    const attackerJwk = await crypto.subtle.exportKey('jwk', attacker.publicKey)
    const head = `${json({ alg: 'ES256', typ: 'kyumi-room+jwt', kid: 'k1', jwk: attackerJwk })}.${json(claims)}`
    const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, attacker.privateKey, Buffer.from(head))
    expect(await verifier.verify(`${head}.${b64(signature)}`, NOW)).toEqual({ ok: false, reason: 'bad_signature' })
  })

  it.each([63, 65, 70])('refuses a %i-byte signature', async (length) => {
    const { claims, sign, verifier } = await setup()
    const [h, p] = (await sign(claims)).split('.')
    expect(await verifier.verify(`${h}.${p}.${b64(new Uint8Array(length))}`, NOW)).toEqual({ ok: false, reason: 'bad_signature' })
  })

  it('refuses a Supabase-shaped access token', async () => {
    const { claims, sign, verifier } = await setup()
    const token = await sign({ ...claims, aud: 'authenticated', role: 'authenticated' }, { alg: 'ES256', typ: 'JWT', kid: 'k1' })
    expect(await verifier.verify(token, NOW)).toEqual({ ok: false, reason: 'unsupported_header' })
  })

  it('refuses a header that is not JSON', async () => {
    const { claims, sign, verifier } = await setup()
    const [, p, s] = (await sign(claims)).split('.')
    expect(await verifier.verify(`${b64(Buffer.from('not json'))}.${p}.${s}`, NOW)).toEqual({ ok: false, reason: 'malformed' })
  })

  it('applies the leeways at their exact boundaries, with a fractional clock', async () => {
    const { claims, sign, verifier } = await setup()
    const token = await sign(claims)
    expect((await verifier.verify(token, claims.exp + 4.999)).ok).toBe(true)
    expect(await verifier.verify(token, claims.exp + 5)).toEqual({ ok: false, reason: 'expired' })
    expect((await verifier.verify(token, claims.nbf - 10)).ok).toBe(true)
    expect(await verifier.verify(token, claims.nbf - 10.001)).toEqual({ ok: false, reason: 'not_yet_valid' })
  })

  it('dedupes capabilities and accepts empty ones (the relay decides what they allow)', async () => {
    const { claims, sign, verifier } = await setup()
    const dup = await verifier.verify(await sign({ ...claims, caps: ['cursor', 'cursor', 'presence'] }), NOW)
    expect(dup.ok && dup.claims.caps).toEqual(['cursor', 'presence'])
    const empty = await verifier.verify(await sign({ ...claims, caps: [] }), NOW)
    expect(empty.ok && empty.claims.caps).toEqual([])
  })
})
