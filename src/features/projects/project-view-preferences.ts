import { useCallback, useSyncExternalStore } from 'react'

import type { ProjectCatalogIdentity } from './project-catalog-runtime-client'
import type {
  ProjectViewDensity,
  ProjectViewGroupBy,
  ProjectViewPartColumn,
  ProjectViewPartFilters,
  ProjectViewPartSort,
  ProjectViewProjectColumn,
  ProjectViewProjectFilters,
  ProjectViewProjectSort,
} from './project-view-model'

type ProjectViewPreferencesIdentity = Pick<ProjectCatalogIdentity, 'organizationId' | 'userId'>

export const PROJECT_VIEW_PREFERENCES_CHANGED = 'kyumi:project-view-preferences-changed'
const PROJECT_VIEW_PREFERENCES_PREFIX = 'kyumi:project-view-preferences:v1'

// Legacy browser preferences remain available as first-import input. Live view
// changes go through the server personal-state controller.

export interface ProjectViewPreferences {
  projectFilters: ProjectViewProjectFilters
  partFilters: ProjectViewPartFilters
  projects: {
    sort: ProjectViewProjectSort
    density: ProjectViewDensity
    groupBy: ProjectViewGroupBy
    columns: ProjectViewProjectColumn[]
  }
  parts: {
    sort: ProjectViewPartSort
    density: ProjectViewDensity
    columns: ProjectViewPartColumn[]
    collapsed: string[]
  }
}

const PROJECT_COLUMNS = new Set<ProjectViewProjectColumn>(['pn', 'rev', 'updated', 'group', 'parts'])
const PART_COLUMNS = new Set<ProjectViewPartColumn>(['pn', 'project', 'rev', 'updated', 'parent'])
const PROJECT_SORTS = new Set<ProjectViewProjectSort>(['updated', 'name', 'created'])
const PART_SORTS = new Set<ProjectViewPartSort>(['updated', 'name', 'assembly'])
const DENSITIES = new Set<ProjectViewDensity>(['roomy', 'compact'])
const GROUPINGS = new Set<ProjectViewGroupBy>(['none', 'group'])
const UPDATED_FILTERS = new Set<ProjectViewProjectFilters['updated']>(['any', '7d', '30d'])
const PART_KINDS = new Set<ProjectViewPartFilters['kinds'][number]>(['part', 'subassembly'])

export const DEFAULT_PROJECT_VIEW_PREFERENCES: Readonly<ProjectViewPreferences> = {
  projectFilters: { updated: 'any', groupIds: [] },
  partFilters: { kinds: [], projectIds: [], updated: 'any' },
  projects: {
    sort: 'updated',
    density: 'roomy',
    groupBy: 'none',
    columns: ['pn', 'rev', 'updated'],
  },
  parts: {
    sort: 'updated',
    density: 'roomy',
    columns: ['pn', 'project', 'rev', 'updated'],
    collapsed: [],
  },
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? [...new Set(value.filter((item): item is string => typeof item === 'string' && Boolean(item)))]
    : []
}

function columns<T extends string>(value: unknown, allowed: ReadonlySet<T>, defaults: readonly T[]): T[] {
  if (!Array.isArray(value)) return [...defaults]
  const parsed = [...new Set(value.filter((item): item is T => typeof item === 'string' && allowed.has(item as T)))]
  return parsed
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

export function normalizeProjectViewPreferences(value: unknown): ProjectViewPreferences {
  const root = record(value)
  const projectFilters = record(root.projectFilters)
  const partFilters = record(root.partFilters)
  const projects = record(root.projects)
  const parts = record(root.parts)
  // A saved owner filter, sort, grouping or column (R17, R209) falls back like
  // any value the view no longer offers.
  return {
    projectFilters: {
      updated: UPDATED_FILTERS.has(projectFilters.updated as ProjectViewProjectFilters['updated'])
        ? projectFilters.updated as ProjectViewProjectFilters['updated']
        : 'any',
      groupIds: stringArray(projectFilters.groupIds),
    },
    partFilters: {
      kinds: stringArray(partFilters.kinds).filter((kind): kind is ProjectViewPartFilters['kinds'][number] => PART_KINDS.has(kind as ProjectViewPartFilters['kinds'][number])),
      projectIds: stringArray(partFilters.projectIds),
      updated: UPDATED_FILTERS.has(partFilters.updated as ProjectViewPartFilters['updated'])
        ? partFilters.updated as ProjectViewPartFilters['updated']
        : 'any',
    },
    projects: {
      sort: PROJECT_SORTS.has(projects.sort as ProjectViewProjectSort)
        ? projects.sort as ProjectViewProjectSort
        : 'updated',
      density: DENSITIES.has(projects.density as ProjectViewDensity)
        ? projects.density as ProjectViewDensity
        : 'roomy',
      groupBy: GROUPINGS.has(projects.groupBy as ProjectViewGroupBy)
        ? projects.groupBy as ProjectViewGroupBy
        : 'none',
      columns: columns(projects.columns, PROJECT_COLUMNS, DEFAULT_PROJECT_VIEW_PREFERENCES.projects.columns),
    },
    parts: {
      sort: PART_SORTS.has(parts.sort as ProjectViewPartSort)
        ? parts.sort as ProjectViewPartSort
        : 'updated',
      density: DENSITIES.has(parts.density as ProjectViewDensity)
        ? parts.density as ProjectViewDensity
        : 'roomy',
      columns: columns(parts.columns, PART_COLUMNS, DEFAULT_PROJECT_VIEW_PREFERENCES.parts.columns),
      collapsed: stringArray(parts.collapsed),
    },
  }
}

export function projectViewPreferencesStorageKey(identity: ProjectViewPreferencesIdentity): string | null {
  if (!identity.userId || !identity.organizationId) return null
  return `${PROJECT_VIEW_PREFERENCES_PREFIX}:${encodeURIComponent(identity.organizationId)}:${encodeURIComponent(identity.userId)}`
}

const snapshots = new Map<string, { raw: string | null; value: ProjectViewPreferences }>()
const memoryFallbacks = new Map<string, ProjectViewPreferences>()

function preferencesSnapshot(identity: ProjectViewPreferencesIdentity): ProjectViewPreferences {
  const key = projectViewPreferencesStorageKey(identity)
  if (!key || typeof window === 'undefined') return DEFAULT_PROJECT_VIEW_PREFERENCES as ProjectViewPreferences
  const memory = memoryFallbacks.get(key)
  if (memory) return memory
  let raw: string | null = null
  try {
    raw = window.localStorage.getItem(key)
  } catch {
    return DEFAULT_PROJECT_VIEW_PREFERENCES as ProjectViewPreferences
  }
  const cached = snapshots.get(key)
  if (cached?.raw === raw) return cached.value
  let parsed: unknown = null
  try {
    parsed = raw ? JSON.parse(raw) : null
  } catch {
    parsed = null
  }
  const value = normalizeProjectViewPreferences(parsed)
  snapshots.set(key, { raw, value })
  return value
}

export function readProjectViewPreferences(identity: ProjectViewPreferencesIdentity): ProjectViewPreferences {
  return preferencesSnapshot(identity)
}

export function writeProjectViewPreferences(
  identity: ProjectViewPreferencesIdentity,
  next: ProjectViewPreferences,
): void {
  const key = projectViewPreferencesStorageKey(identity)
  if (!key || typeof window === 'undefined') return
  const value = normalizeProjectViewPreferences(next)
  const raw = JSON.stringify(value)
  try {
    window.localStorage.setItem(key, raw)
  } catch {
    memoryFallbacks.set(key, value)
    window.dispatchEvent(new CustomEvent(PROJECT_VIEW_PREFERENCES_CHANGED, { detail: key }))
    return
  }
  memoryFallbacks.delete(key)
  snapshots.set(key, { raw, value })
  window.dispatchEvent(new CustomEvent(PROJECT_VIEW_PREFERENCES_CHANGED, { detail: key }))
}

export function useProjectViewPreferences(identity: ProjectViewPreferencesIdentity): ProjectViewPreferences {
  const key = projectViewPreferencesStorageKey(identity)
  const organizationId = identity.organizationId
  const userId = identity.userId
  const subscribe = useCallback((notify: () => void) => {
    if (!key || typeof window === 'undefined') return () => {}
    const onStorage = (event: StorageEvent) => {
      if (event.key !== key) return
      snapshots.delete(key)
      memoryFallbacks.delete(key)
      notify()
    }
    const onLocalChange = (event: Event) => {
      if ((event as CustomEvent<string>).detail === key) notify()
    }
    window.addEventListener('storage', onStorage)
    window.addEventListener(PROJECT_VIEW_PREFERENCES_CHANGED, onLocalChange)
    return () => {
      window.removeEventListener('storage', onStorage)
      window.removeEventListener(PROJECT_VIEW_PREFERENCES_CHANGED, onLocalChange)
    }
  }, [key])
  const getSnapshot = useCallback(() => preferencesSnapshot({ organizationId, userId }), [organizationId, userId])
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
