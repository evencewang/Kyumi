export interface ProjectViewRecent {
  id: string
  name: string
}

export interface ProjectViewRecentsIdentity {
  userId?: string | null
  organizationId?: string | null
}

export const PROJECT_VIEW_RECENTS_CHANGED = 'kyumi:project-view:recents-changed'

const STORAGE_PREFIX = 'kyumi:project-view:recents:v1'
const MAX_RECENTS = 3

export function projectViewRecentsStorageKey(
  identity: ProjectViewRecentsIdentity,
): string | null {
  const userId = identity.userId?.trim()
  const organizationId = identity.organizationId?.trim()
  if (!userId || !organizationId) return null
  return `${STORAGE_PREFIX}:${encodeURIComponent(userId)}:${encodeURIComponent(organizationId)}`
}

function browserStorage(): Storage | null {
  if (typeof window === 'undefined') return null
  try {
    return window.localStorage
  } catch {
    return null
  }
}

function normalizeRecents(value: unknown): ProjectViewRecent[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const recents: ProjectViewRecent[] = []
  for (const candidate of value) {
    if (!candidate || typeof candidate !== 'object') continue
    const id = 'id' in candidate && typeof candidate.id === 'string'
      ? candidate.id.trim()
      : ''
    const name = 'name' in candidate && typeof candidate.name === 'string'
      ? candidate.name.trim()
      : ''
    if (!id || !name || seen.has(id)) continue
    seen.add(id)
    recents.push({ id, name })
    if (recents.length === MAX_RECENTS) break
  }
  return recents
}

export function readProjectViewRecents(
  identity: ProjectViewRecentsIdentity,
  storage: Storage | null = browserStorage(),
): ProjectViewRecent[] {
  const key = projectViewRecentsStorageKey(identity)
  if (!key || !storage) return []
  try {
    return normalizeRecents(JSON.parse(storage.getItem(key) ?? '[]'))
  } catch {
    return []
  }
}

function announceChange(key: string, storage: Storage | null): void {
  if (storage !== browserStorage() || typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(PROJECT_VIEW_RECENTS_CHANGED, { detail: { key } }))
}

function writeProjectViewRecents(
  identity: ProjectViewRecentsIdentity,
  recents: ProjectViewRecent[],
  storage: Storage | null,
): ProjectViewRecent[] {
  const key = projectViewRecentsStorageKey(identity)
  const normalized = normalizeRecents(recents)
  if (!key || !storage) return normalized
  try {
    if (normalized.length) storage.setItem(key, JSON.stringify(normalized))
    else storage.removeItem(key)
    announceChange(key, storage)
  } catch {
    // Browser privacy and quota failures leave navigation usable without Recents.
  }
  return normalized
}

// Legacy browser Recents remain available as first-import input. Live visits,
// removals and Clear go through the server personal-state controller.
export function rememberProjectViewRecent(
  identity: ProjectViewRecentsIdentity,
  recent: ProjectViewRecent,
  storage: Storage | null = browserStorage(),
): ProjectViewRecent[] {
  const current = readProjectViewRecents(identity, storage)
  return writeProjectViewRecents(
    identity,
    [recent, ...current.filter((item) => item.id !== recent.id)],
    storage,
  )
}

// Preserve the old browser helper for migration callers; server GET resolves
// current names for the live sidebar without changing MRU order.
export function renameProjectViewRecent(
  identity: ProjectViewRecentsIdentity,
  projectId: string,
  name: string,
  storage: Storage | null = browserStorage(),
): ProjectViewRecent[] {
  return writeProjectViewRecents(
    identity,
    readProjectViewRecents(identity, storage).map((item) => (
      item.id === projectId ? { ...item, name } : item
    )),
    storage,
  )
}

export function removeProjectViewRecent(
  identity: ProjectViewRecentsIdentity,
  projectId: string,
  storage: Storage | null = browserStorage(),
): ProjectViewRecent[] {
  return writeProjectViewRecents(
    identity,
    readProjectViewRecents(identity, storage).filter((item) => item.id !== projectId),
    storage,
  )
}

export function clearProjectViewRecents(
  identity: ProjectViewRecentsIdentity,
  storage: Storage | null = browserStorage(),
): ProjectViewRecent[] {
  return writeProjectViewRecents(identity, [], storage)
}
