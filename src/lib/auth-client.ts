import { createAuditedLogoutFetch } from './audited-logout-fetch'
import { getBackendApiBaseUrl } from './runtime-mode'
import { selfHostedAnonKey } from './self-hosted-runtime'

export interface User {
  id: string
  email?: string
  updated_at?: string
  user_metadata: Record<string, unknown>
}

export interface Session {
  user: User
  access_token: string
  refresh_token: string
  expires_at: number
}

export class AuthError extends Error {
  readonly code: string
  readonly status: number

  constructor(message: string, code: string, status: number) {
    super(message)
    this.code = code
    this.status = status
  }
}

type Result<T> = { data: T; error: null } | { data: null; error: AuthError }
type Listener = (event: 'SIGNED_IN' | 'SIGNED_OUT' | 'TOKEN_REFRESHED' | 'USER_UPDATED', session: Session | null) => void
type EmailToken = { type: string; token_hash: string } | { type: string; email: string; token: string }

const pageOrigin = typeof window === 'undefined' ? 'http://localhost' : window.location.origin
const origin = selfHostedAnonKey ? pageOrigin : import.meta.env.VITE_SUPABASE_URL ?? pageOrigin
const publicKey = selfHostedAnonKey || import.meta.env.VITE_SUPABASE_ANON_KEY
const authUrl = `${origin.replace(/\/$/, '')}/auth/v1`
const fetchAuth = createAuditedLogoutFetch({ supabaseUrl: origin, backendBaseUrl: getBackendApiBaseUrl })
const storageKey = `kyumi-session:${authUrl}`
const listeners = new Set<Listener>()
let sessionWithoutStorage: Session | null = null
let refreshWork: Promise<Session | null> | undefined

function parseSession(value: Session | null): Session | null {
  if (!value || typeof value.access_token !== 'string' || typeof value.refresh_token !== 'string'
    || !Number.isFinite(value.expires_at) || typeof value.user?.id !== 'string') return null
  return value
}

function readSession(): Session | null {
  try {
    return parseSession(JSON.parse(localStorage.getItem(storageKey) ?? 'null'))
  } catch {
    return sessionWithoutStorage
  }
}

function publish(event: Parameters<Listener>[0], session: Session | null) {
  for (const listener of listeners) listener(event, session)
}

function saveSession(session: Session | null, event: Parameters<Listener>[0]) {
  sessionWithoutStorage = session
  try {
    if (session) localStorage.setItem(storageKey, JSON.stringify(session))
    else localStorage.removeItem(storageKey)
  } catch {
    // The memory session also supports browsers that disable local storage.
  }
  publish(event, session)
}

async function request<T>(path: string, options: {
  method?: 'POST' | 'PUT'; body?: object; session?: Session
} = {}): Promise<Result<T>> {
  const headers = new Headers({ Accept: 'application/json' })
  if (publicKey) headers.set('apikey', publicKey)
  if (options.body) headers.set('Content-Type', 'application/json')
  if (options.session) headers.set('Authorization', `Bearer ${options.session.access_token}`)
  try {
    const response = await fetchAuth(`${authUrl}${path}`, {
      method: options.method,
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
    })
    if (response.status === 204) return { data: null as T, error: null }
    const payload = await response.json()
    if (!response.ok) {
      return { data: null, error: new AuthError(payload.msg ?? payload.message ?? 'Authentication failed.',
                                                payload.error_code ?? payload.code ?? 'auth_error', response.status) }
    }
    return { data: payload as T, error: null }
  } catch {
    return { data: null, error: new AuthError('Could not reach the sign-in service.', 'auth_unavailable', 503) }
  }
}

async function refreshIfNeeded(): Promise<Session | null> {
  const previous = readSession()
  if (!previous || previous.expires_at * 1000 > Date.now() + 90_000) return previous
  const result = await request<Session>('/token?grant_type=refresh_token', {
    method: 'POST', body: { refresh_token: previous.refresh_token },
  })
  const current = readSession()
  if (current?.refresh_token !== previous.refresh_token) return current
  if (result.error) {
    if (result.error.status === 400 || result.error.status === 401 || result.error.status === 403) {
      saveSession(null, 'SIGNED_OUT')
      return null
    }
    return previous.expires_at * 1000 > Date.now() ? previous : null
  }
  const refreshed = parseSession(result.data)
  if (!refreshed) return null
  saveSession(refreshed, 'TOKEN_REFRESHED')
  return refreshed
}

async function currentSession(): Promise<Session | null> {
  const session = readSession()
  if (!session || session.expires_at * 1000 > Date.now() + 90_000) return session
  refreshWork ??= withSessionLock(refreshIfNeeded).finally(() => { refreshWork = undefined })
  return await refreshWork
}

async function withSessionLock<T>(work: () => Promise<T>): Promise<T> {
  return await (navigator.locks ? navigator.locks.request(storageKey, work) : work())
}

function acceptSession(result: Result<Session>) {
  if (result.error) return { data: { session: null, user: null }, error: result.error }
  const session = parseSession(result.data)
  if (!session) return { data: { session: null, user: null }, error: new AuthError('The session was invalid.', 'invalid_session', 502) }
  saveSession(session, 'SIGNED_IN')
  return { data: { session, user: session.user }, error: null }
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== storageKey && event.key !== null) return
    const session = readSession()
    publish(session ? 'SIGNED_IN' : 'SIGNED_OUT', session)
  })
  window.setInterval(() => {
    if (document.visibilityState === 'visible') void currentSession()
  }, 30_000)
}

export const authClient = {
  async getSession() {
    return { data: { session: await currentSession() } }
  },
  onAuthStateChange(listener: Listener) {
    listeners.add(listener)
    return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } }
  },
  async signInWithPassword(credentials: { email: string; password: string }) {
    return acceptSession(await request<Session>('/token?grant_type=password', { method: 'POST', body: credentials }))
  },
  async signInWithOtp({ email, options }: {
    email: string; options: { shouldCreateUser: boolean; emailRedirectTo: string; data?: object }
  }) {
    return request(`/otp?${new URLSearchParams({ redirect_to: options.emailRedirectTo })}`, {
      method: 'POST', body: { email, create_user: options.shouldCreateUser, data: options.data },
    })
  },
  async resetPasswordForEmail(email: string, { redirectTo }: { redirectTo: string }) {
    return request(`/recover?${new URLSearchParams({ redirect_to: redirectTo })}`, { method: 'POST', body: { email } })
  },
  async verifyOtp(body: EmailToken) {
    return acceptSession(await request<Session>('/verify', { method: 'POST', body }))
  },
  async getUser() {
    const session = await currentSession()
    if (!session) return { data: { user: null }, error: null }
    const result = await request<User>('/user', { session })
    return { data: { user: result.data }, error: result.error }
  },
  async updateUser(body: { password: string; data?: object }) {
    const session = await currentSession()
    if (!session) return { error: new AuthError('Sign in to update your password.', 'session_not_found', 401) }
    const result = await request<User>('/user', { method: 'PUT', body, session })
    const current = readSession()
    if (result.data && current?.access_token === session.access_token) {
      saveSession({ ...current, user: result.data }, 'USER_UPDATED')
    }
    return { error: result.error }
  },
  async signOut() {
    await currentSession()
    const signOut = async () => {
      const session = readSession()
      if (!session) return { error: null }
      const result = await request('/logout?scope=global', { method: 'POST', session })
      if (!result.error && readSession()?.refresh_token === session.refresh_token) saveSession(null, 'SIGNED_OUT')
      return { error: result.error }
    }
    return withSessionLock(signOut)
  },
}
