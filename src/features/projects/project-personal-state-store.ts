import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { toast } from 'sonner'

import {
  projectPersonalStateRuntime,
  ProjectPersonalStateRuntimeError,
  type ProjectPersonalStatePort,
  type ProjectPersonalStateWire,
} from './project-personal-state-runtime-client'
import {
  DEFAULT_PROJECT_VIEW_PREFERENCES,
  normalizeProjectViewPreferences,
  readProjectViewPreferences,
  type ProjectViewPreferences,
} from './project-view-preferences'
import { readProjectViewRecents, type ProjectViewRecent, type ProjectViewRecentsIdentity } from './project-view-recents'

type SectionStatus = 'idle' | 'loading' | 'ready' | 'unavailable'

export interface ProjectPersonalStateSnapshot {
  preferences: ProjectViewPreferences
  preferencesStatus: SectionStatus
  recents: ProjectViewRecent[]
  recentsStatus: SectionStatus
}

export interface ProjectPersonalStateImports {
  preferences: () => ProjectViewPreferences
  recents: () => ProjectViewRecent[]
}

const EMPTY_SNAPSHOT: ProjectPersonalStateSnapshot = {
  preferences: normalizeProjectViewPreferences(DEFAULT_PROJECT_VIEW_PREFERENCES),
  preferencesStatus: 'idle',
  recents: [],
  recentsStatus: 'idle',
}

const PREFERENCE_PATHS = [
  'projectFilters.updated', 'projectFilters.groupIds',
  'partFilters.kinds', 'partFilters.projectIds', 'partFilters.updated',
  'projects.sort', 'projects.density', 'projects.groupBy', 'projects.columns',
  'parts.sort', 'parts.density', 'parts.columns', 'parts.collapsed',
] as const

type PreferencePath = typeof PREFERENCE_PATHS[number]

function field(preferences: ProjectViewPreferences, path: PreferencePath): unknown {
  const [section, name] = path.split('.')
  return (preferences as unknown as Record<string, Record<string, unknown>>)[section]?.[name]
}

function setField(preferences: ProjectViewPreferences, path: PreferencePath, value: unknown): void {
  const [section, name] = path.split('.')
  ;(preferences as unknown as Record<string, Record<string, unknown>>)[section]![name] = value
}

function sameValue(first: unknown, second: unknown): boolean {
  return JSON.stringify(first) === JSON.stringify(second)
}

function normalizedRecents(value: ProjectPersonalStateWire['recents']): ProjectViewRecent[] {
  const seen = new Set<string>()
  const recents: ProjectViewRecent[] = []
  for (const item of value) {
    if (!item.id || !item.name || seen.has(item.id)) continue
    seen.add(item.id)
    recents.push({ id: item.id, name: item.name })
    if (recents.length === 3) break
  }
  return recents
}

function failureNotice(message: string): void {
  toast.error(message)
}

export class ProjectPersonalStateController {
  private snapshot: ProjectPersonalStateSnapshot = EMPTY_SNAPSHOT
  private confirmed = normalizeProjectViewPreferences(DEFAULT_PROJECT_VIEW_PREFERENCES)
  private versions: Record<string, number> = {}
  private visibleVersions: Record<string, number> = {}
  private listeners = new Set<() => void>()
  private preferenceQueue: Promise<void> = Promise.resolve()
  private recentQueue: Promise<void> = Promise.resolve()
  private preferenceOpen = 0
  private recentsEpoch = 0
  private fieldSequence = new Map<PreferencePath, number>()
  private recentLoad: Promise<void> | null = null
  private preferenceLoad: Promise<void> | null = null
  private refreshAfterLoad = false
  private readonly port: ProjectPersonalStatePort
  private readonly notice: (message: string) => void
  private readonly imports: ProjectPersonalStateImports

  constructor(
    identity: ProjectViewRecentsIdentity,
    port: ProjectPersonalStatePort = projectPersonalStateRuntime(identity),
    notice: (message: string) => void = failureNotice,
    imports: ProjectPersonalStateImports = {
      preferences: () => readProjectViewPreferences({
        userId: identity.userId ?? undefined,
        organizationId: identity.organizationId ?? undefined,
      }),
      recents: () => readProjectViewRecents(identity),
    },
  ) {
    this.port = port
    this.notice = notice
    this.imports = imports
  }

  getSnapshot = (): ProjectPersonalStateSnapshot => this.snapshot

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private publish(patch: Partial<ProjectPersonalStateSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch }
    for (const listener of this.listeners) listener()
  }

  private acceptPreferences(state: ProjectPersonalStateWire, visible: boolean, touched: readonly PreferencePath[] = []): void {
    this.confirmed = normalizeProjectViewPreferences(state.preferences)
    this.versions = { ...state.field_versions }
    if (visible) {
      this.visibleVersions = { ...this.versions }
      this.publish({ preferences: this.confirmed, preferencesStatus: 'ready' })
    } else {
      for (const path of touched) this.visibleVersions[path] = this.versions[path] ?? 0
    }
  }

  /**
   * Card 5.31 (R5-8): one open at a time. A second open while one is out (React's development double mount, or two
   * screens mounting together) joins it, so a person's first visit sends one `initialize`, not one per open.
   */
  openPreferences(): Promise<void> {
    if (this.preferenceLoad) return this.preferenceLoad
    const load: Promise<void> = this.loadPreferences().finally(() => {
      if (this.preferenceLoad === load) this.preferenceLoad = null
    })
    this.preferenceLoad = load
    return load
  }

  private async loadPreferences(): Promise<void> {
    const open = ++this.preferenceOpen
    this.publish({
      preferences: normalizeProjectViewPreferences(DEFAULT_PROJECT_VIEW_PREFERENCES),
      preferencesStatus: 'loading',
    })
    try {
      await this.preferenceQueue
      let state = await this.port.read()
      if (!state.preferences_initialized) {
        state = await this.port.initialize({ preferences: this.imports.preferences() })
      }
      if (open !== this.preferenceOpen) return
      if (!state.preferences_initialized) throw new Error('Preferences were not initialized.')
      this.acceptPreferences(state, true)
    } catch {
      if (open !== this.preferenceOpen) return
      this.publish({ preferencesStatus: 'unavailable' })
      this.notice('View settings are unavailable. Changes cannot be saved right now.')
    }
  }

  updatePreferences(change: (draft: ProjectViewPreferences) => void): void {
    if (this.snapshot.preferencesStatus !== 'ready') {
      this.notice('View settings are unavailable. Changes cannot be saved right now.')
      return
    }
    const next = normalizeProjectViewPreferences(this.snapshot.preferences)
    change(next)
    const normalized = normalizeProjectViewPreferences(next)
    const changed = PREFERENCE_PATHS.filter((path) => !sameValue(
      field(this.snapshot.preferences, path), field(normalized, path),
    ))
    if (!changed.length) return
    const values = Object.fromEntries(changed.map((path) => [path, field(normalized, path)]))
    const sequences = Object.fromEntries(changed.map((path) => {
      const sequence = (this.fieldSequence.get(path) ?? 0) + 1
      this.fieldSequence.set(path, sequence)
      return [path, sequence]
    }))
    this.publish({ preferences: normalized })

    this.preferenceQueue = this.preferenceQueue.then(async () => {
      if (this.snapshot.preferencesStatus === 'unavailable') {
        this.settleFields(changed, sequences, this.confirmed)
        this.notice('View settings are unavailable. Changes cannot be saved right now.')
        return
      }
      const expected_versions = Object.fromEntries(changed.map((path) => [path, this.visibleVersions[path] ?? 0]))
      try {
        const state = await this.port.patchPreferences({ changes: values, expected_versions })
        this.acceptPreferences(state, false, changed)
        this.settleFields(changed, sequences, this.confirmed)
      } catch (error) {
        let reconciled = false
        if (error instanceof ProjectPersonalStateRuntimeError
          && (error.certainty === 'uncertain' || error.status === 409)) {
          try {
            const fresh = await this.port.read()
            if (!fresh.preferences_initialized) throw new Error('Preferences were not initialized.')
            this.acceptPreferences(fresh, false, changed)
            reconciled = error.certainty === 'uncertain' && changed.every((path) => (
              sameValue(field(this.confirmed, path), values[path])
              && (this.visibleVersions[path] ?? 0) > expected_versions[path]!
            ))
          } catch {
            this.publish({ preferencesStatus: 'unavailable' })
          }
        }
        this.settleFields(changed, sequences, this.confirmed)
        if (!reconciled) this.notice('View settings could not be saved. The last saved values were restored.')
      }
    })
  }

  private settleFields(
    paths: readonly PreferencePath[],
    sequences: Record<string, number>,
    confirmed: ProjectViewPreferences,
  ): void {
    const next = normalizeProjectViewPreferences(this.snapshot.preferences)
    let changed = false
    for (const path of paths) {
      if (this.fieldSequence.get(path) !== sequences[path]) continue
      setField(next, path, field(confirmed, path))
      changed = true
    }
    if (changed) this.publish({ preferences: next })
  }

  private async readRecents(): Promise<void> {
    const epoch = this.recentsEpoch
    try {
      let state = await this.port.read()
      if (!state.recents_initialized) {
        state = await this.port.initialize({
          recent_project_ids: this.imports.recents().map((recent) => recent.id),
        })
      }
      if (epoch !== this.recentsEpoch) return
      if (!state.recents_initialized) throw new Error('Recents were not initialized.')
      this.publish({ recents: normalizedRecents(state.recents), recentsStatus: 'ready' })
    } catch {
      if (epoch !== this.recentsEpoch) return
      this.publish({ recents: [], recentsStatus: 'unavailable' })
      this.notice('Recents are unavailable right now.')
    }
  }

  openRecents(hideUntilLoaded = false): Promise<void> {
    if (hideUntilLoaded) {
      this.recentsEpoch += 1
      this.publish({ recents: [], recentsStatus: 'loading' })
    }
    if (this.recentLoad) {
      return hideUntilLoaded
        ? this.recentLoad.then(() => this.openRecents())
        : this.recentLoad
    }
    const task = this.recentQueue.then(() => this.readRecents())
    this.recentQueue = task.catch(() => {})
    this.recentLoad = task.finally(() => { this.recentLoad = null })
    return this.recentLoad
  }

  refreshRecents(): void {
    if (this.recentLoad) {
      if (this.refreshAfterLoad) return
      this.refreshAfterLoad = true
      void this.recentLoad.then(() => {
        this.refreshAfterLoad = false
        void this.openRecents()
      })
      return
    }
    void this.openRecents()
  }

  invalidateRecents(): void {
    this.recentsEpoch += 1
    this.publish({ recents: [], recentsStatus: 'loading' })
    this.refreshRecents()
  }

  private enqueueRecent(
    mutate: () => Promise<ProjectPersonalStateWire>,
    succeeded: (recents: ProjectViewRecent[]) => boolean,
  ): Promise<void> {
    const epoch = this.recentsEpoch
    const task = this.recentQueue.then(async () => {
      if (this.snapshot.recentsStatus !== 'ready') await this.readRecents()
      if (this.snapshot.recentsStatus !== 'ready') return
      try {
        const state = await mutate()
        if (epoch === this.recentsEpoch) {
          this.publish({ recents: normalizedRecents(state.recents), recentsStatus: 'ready' })
        }
      } catch (error) {
        if (error instanceof ProjectPersonalStateRuntimeError && error.certainty === 'uncertain') {
          await this.readRecents()
          if (this.snapshot.recentsStatus === 'ready' && succeeded(this.snapshot.recents)) return
        } else if (error instanceof ProjectPersonalStateRuntimeError && (error.status === 401 || error.status === 403)) {
          this.publish({ recents: [], recentsStatus: 'unavailable' })
        }
        this.notice('Recents could not be saved.')
      }
    })
    this.recentQueue = task.catch(() => {})
    return task
  }

  visit(projectId: string): Promise<void> {
    return this.enqueueRecent(() => this.port.visit(projectId), (recents) => recents[0]?.id === projectId)
  }

  remove(projectId: string): Promise<void> {
    return this.enqueueRecent(() => this.port.remove(projectId), (recents) => !recents.some((item) => item.id === projectId))
  }

  clear(): Promise<void> {
    return this.enqueueRecent(() => this.port.clear(), (recents) => recents.length === 0)
  }

  renameLocally(projectId: string, name: string): void {
    if (this.snapshot.recentsStatus === 'ready') {
      this.publish({
        recents: this.snapshot.recents.map((item) => item.id === projectId ? { ...item, name } : item),
      })
    }
    this.refreshRecents()
  }

  evictLocally(projectIds: ReadonlySet<string>): void {
    this.publish({ recents: this.snapshot.recents.filter((item) => !projectIds.has(item.id)) })
    this.refreshRecents()
  }
}

const controllers = new Map<string, ProjectPersonalStateController>()

function identityKey(identity: ProjectViewRecentsIdentity): string | null {
  if (!identity.userId || !identity.organizationId) return null
  return JSON.stringify([identity.userId, identity.organizationId])
}

function controllerFor(identity: ProjectViewRecentsIdentity): ProjectPersonalStateController | null {
  const key = identityKey(identity)
  if (!key) return null
  let controller = controllers.get(key)
  if (!controller) {
    controller = new ProjectPersonalStateController({ userId: identity.userId, organizationId: identity.organizationId })
    controllers.set(key, controller)
  }
  return controller
}

export function useProjectPersonalPreferences(identity: ProjectViewRecentsIdentity) {
  const userId = identity.userId
  const organizationId = identity.organizationId
  const key = identityKey({ userId, organizationId })
  const [openedKey, setOpenedKey] = useState<string | null>(null)
  const controller = useMemo(() => controllerFor({ userId, organizationId }), [userId, organizationId])
  useEffect(() => {
    let active = true
    if (controller) {
      void controller.openPreferences().then(() => {
        if (active) setOpenedKey(key)
      })
    }
    return () => { active = false }
  }, [controller, key])
  const subscribe = useCallback((notify: () => void) => controller?.subscribe(notify) ?? (() => {}), [controller])
  const getSnapshot = useCallback(() => controller?.getSnapshot() ?? EMPTY_SNAPSHOT, [controller])
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  return {
    preferences: openedKey === key ? snapshot.preferences : EMPTY_SNAPSHOT.preferences,
    status: openedKey === key ? snapshot.preferencesStatus : 'loading',
    update: (change: (draft: ProjectViewPreferences) => void) => {
      if (openedKey !== key) {
        failureNotice('View settings are still loading. Try again shortly.')
        return
      }
      controller?.updatePreferences(change)
    },
  }
}

export function useProjectPersonalRecents(identity: ProjectViewRecentsIdentity, accessContext?: string) {
  const userId = identity.userId
  const organizationId = identity.organizationId
  const key = identityKey({ userId, organizationId })
  const accessKey = JSON.stringify([key, accessContext ?? null])
  const [openedKey, setOpenedKey] = useState<string | null>(null)
  const controller = useMemo(() => controllerFor({ userId, organizationId }), [userId, organizationId])
  useEffect(() => {
    let active = true
    if (controller) {
      void controller.openRecents(true).then(() => {
        if (active) setOpenedKey(accessKey)
      })
    }
    return () => { active = false }
  }, [controller, accessKey])
  useEffect(() => {
    if (!controller) return
    const onFocus = () => controller.invalidateRecents()
    const onVisibility = () => {
      if (document.visibilityState === 'visible') controller.invalidateRecents()
    }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [controller])
  const subscribe = useCallback((notify: () => void) => controller?.subscribe(notify) ?? (() => {}), [controller])
  const getSnapshot = useCallback(() => controller?.getSnapshot() ?? EMPTY_SNAPSHOT, [controller])
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  return {
    recents: openedKey === accessKey ? snapshot.recents : [],
    status: openedKey === accessKey ? snapshot.recentsStatus : 'loading',
    controller,
  }
}

export function visitProjectPersonalRecent(identity: ProjectViewRecentsIdentity, projectId: string): void {
  void controllerFor(identity)?.visit(projectId)
}

export function refreshProjectPersonalRecents(identity: ProjectViewRecentsIdentity): void {
  controllerFor(identity)?.refreshRecents()
}

export function invalidateProjectPersonalRecentsAccess(identity: ProjectViewRecentsIdentity): void {
  controllerFor(identity)?.invalidateRecents()
}

export function renameProjectPersonalRecent(identity: ProjectViewRecentsIdentity, projectId: string, name: string): void {
  controllerFor(identity)?.renameLocally(projectId, name)
}

export function evictProjectPersonalRecents(identity: ProjectViewRecentsIdentity, projectIds: ReadonlySet<string>): void {
  controllerFor(identity)?.evictLocally(projectIds)
}
