/**
 * Keep Supabase's session lock, storage cleanup and SIGNED_OUT broadcast. Only
 * its Auth logout request goes through our server, which records the provider
 * outcome. Calling getSession here would deadlock on the SDK's existing lock.
 */
export function createAuditedLogoutFetch(options: {
  supabaseUrl: string
  backendBaseUrl: () => string
  fetch?: typeof fetch
}): typeof fetch {
  const rawFetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init))
  const logoutUrl = new URL(`${options.supabaseUrl.replace(/\/$/, '')}/auth/v1/logout`)
  const operations = new Map<string, string>()

  function uncertain(message = 'Could not confirm sign out. Please try again.') {
    // The SDK intentionally clears sessions for 401/403/404. Those statuses
    // cannot represent our unknown outcome, even when the API returned one.
    return new Response(JSON.stringify({ code: 'logout_unconfirmed', message }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  return async (input, init) => {
    const requestUrl = new URL(input instanceof Request ? input.url : String(input))
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
    if (method !== 'POST' || requestUrl.origin !== logoutUrl.origin || requestUrl.pathname !== logoutUrl.pathname) {
      return rawFetch(input, init)
    }
    if ((requestUrl.searchParams.get('scope') ?? 'global') !== 'global') {
      return uncertain('This application supports signing out of all sessions. Please use Sign out.')
    }
    const headers = new Headers(input instanceof Request ? input.headers : undefined)
    new Headers(init?.headers).forEach((value, name) => headers.set(name, value))
    const authorization = headers.get('Authorization')
    if (!authorization?.startsWith('Bearer ')) return uncertain()

    try {
      // Retain only a credential fingerprint between retries, never its token.
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(authorization))
      const fingerprint = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
      const operationId = operations.get(fingerprint) ?? crypto.randomUUID()
      operations.set(fingerprint, operationId)
      const result = await rawFetch(`${options.backendBaseUrl().replace(/\/$/, '')}/auth/logout`, {
        method: 'POST',
        headers: { Authorization: authorization, 'Content-Type': 'application/json', 'X-Operation-ID': operationId },
        body: JSON.stringify({ scope: 'global' }),
        signal: init?.signal ?? (input instanceof Request ? input.signal : undefined),
      })
      if (result.status !== 200) return uncertain()
      const body: unknown = await result.json()
      if (!body || typeof body !== 'object' || !('status' in body) || body.status !== 'confirmed') return uncertain()
      operations.delete(fingerprint)
      return new Response(null, { status: 204 })
    } catch {
      return uncertain()
    }
  }
}
