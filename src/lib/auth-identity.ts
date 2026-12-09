export interface AuthIdentitySnapshot {
  generation: number
  userId: string | null
}

export interface AuthIdentityTransition {
  previousUserId: string | null
  nextUserId: string | null
  generation: number
}

export type AuthIdentityChangedError = Error & { name: 'AuthIdentityChangedError' }

let currentIdentity: AuthIdentitySnapshot = {
  generation: 0,
  userId: null,
}
let identityInitialized = false

/** AuthProvider is the sole writer; async feature operations only take snapshots. */
export function setCurrentAuthIdentity(userId: string | null): void {
  identityInitialized = true
  if (currentIdentity.userId === userId) return
  currentIdentity = {
    generation: currentIdentity.generation + 1,
    userId,
  }
}

export function captureAuthIdentity(expectedUserId?: string | null): AuthIdentitySnapshot {
  return {
    generation: currentIdentity.generation,
    // Supplying the feature's current user keeps isolated hook tests useful
    // before AuthProvider has initialized this process-wide generation.
    userId: expectedUserId === undefined ? currentIdentity.userId : expectedUserId,
  }
}

export function isCurrentAuthUser(userId: string | null | undefined): userId is string {
  return !!userId && currentIdentity.userId === userId
}

export function authIdentityChanged(snapshot: AuthIdentitySnapshot): boolean {
  return currentIdentity.generation !== snapshot.generation
    || (identityInitialized && currentIdentity.userId !== snapshot.userId)
}

export function assertAuthIdentityUnchanged(
  snapshot: AuthIdentitySnapshot,
  message = 'Your signed-in account changed while this operation was running. Reopen the draft and try again.',
): void {
  if (!authIdentityChanged(snapshot)) return
  const error = new Error(message)
  error.name = 'AuthIdentityChangedError'
  throw error
}

export function isAuthIdentityChangedError(error: unknown): error is AuthIdentityChangedError {
  return error instanceof Error && error.name === 'AuthIdentityChangedError'
}
