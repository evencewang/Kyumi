import { authClient } from '@/lib/auth-client'

export const ACTIVE_ORG_STORAGE_KEY_PREFIX = 'kyumi:active-org:v1:'
let activeSelection: { userId: string; orgId: string | null } | null = null

export function activeOrgStorageKey(userId: string): string {
  return `${ACTIVE_ORG_STORAGE_KEY_PREFIX}${userId}`
}

export function readSavedActiveOrgId(userId: string): string | null {
  try {
    const saved = globalThis.localStorage?.getItem(activeOrgStorageKey(userId))
    return saved && saved.trim().length > 0 ? saved : null
  } catch {
    return null
  }
}

export function writeSavedActiveOrgId(userId: string, orgId: string): void {
  try {
    globalThis.localStorage?.setItem(activeOrgStorageKey(userId), orgId)
  } catch {
    // localStorage can be unavailable in private or restricted browser contexts.
  }
}

export function removeSavedActiveOrgId(userId: string): void {
  try {
    globalThis.localStorage?.removeItem(activeOrgStorageKey(userId))
  } catch {
    // localStorage can be unavailable in private or restricted browser contexts.
  }
}

export function publishActiveOrganizationSelection(
  userId: string | null,
  orgId: string | null,
): void {
  activeSelection = userId ? { userId, orgId } : null
}

/** The active org selector for a known user, read without waiting for the session. */
export function peekActiveOrganizationId(userId: string): string | null {
  if (activeSelection?.userId === userId) return activeSelection.orgId
  return readSavedActiveOrgId(userId)
}

export async function getSupabaseActiveOrganizationId(): Promise<string | null> {
  const { data: { session } } = await authClient.getSession()
  const userId = session?.user.id
  if (!userId) return null
  if (activeSelection?.userId === userId) return activeSelection.orgId
  return readSavedActiveOrgId(userId)
}
