import {
  ROOT_OCCURRENCE_KEY,
  displayProjectIdentity,
  occurrenceRows,
} from '@/features/_shared'

import type { components } from '@/features/_shared'
import type {
  PartCatalogItemWire,
  ProjectCatalogItemWire,
} from './project-catalog-runtime-client'
import { EMPTY_DISPLAY } from '@/lib/ui-copy'

export type ProjectViewDensity = 'roomy' | 'compact'
export type ProjectViewGroupBy = 'none' | 'group'
export type ProjectViewUpdatedFilter = 'any' | '7d' | '30d'
export type ProjectViewProjectSort = 'updated' | 'name' | 'created'
export type ProjectViewPartSort = 'updated' | 'name' | 'assembly'
export type ProjectViewProjectColumn = 'pn' | 'rev' | 'updated' | 'group' | 'parts'
export type ProjectViewPartColumn = 'pn' | 'project' | 'rev' | 'updated' | 'parent'

export interface ProjectViewProjectFilters {
  updated: ProjectViewUpdatedFilter
  groupIds: string[]
}

export interface ProjectViewPartFilters {
  kinds: ProjectViewPart['kind'][]
  projectIds: string[]
  updated: ProjectViewUpdatedFilter
}

export interface ProjectViewGroup {
  id: string
  name: string
  description: string | null
  visibility: 'just_me' | 'everyone'
  version: number
  creatorUserId: string
  creatorDisplayName: string | null
  createdAt: string
  updatedAt: string
  projectCount: number
  canManage: boolean
  projectIds: string[]
}

export function projectViewGroupLabel(group: ProjectViewGroup, groups: readonly ProjectViewGroup[]): string {
  const normalized = group.name.trim().toLocaleLowerCase()
  const repeated = groups.some((other) => (
    other.id !== group.id && other.name.trim().toLocaleLowerCase() === normalized
  ))
  return repeated ? `${group.name} (${group.visibility === 'just_me' ? 'Just me' : 'Everyone'})` : group.name
}

export interface ProjectViewProject {
  source: ProjectCatalogItemWire
  id: string
  name: string
  number: string | null
  description: string | null
  /** `creating` is a new project whose STEP is still importing (R292). */
  status: 'active' | 'archived' | 'creating'
  revision: string | null
  createdAt: string
  updatedAt: string
  contentUpdatedAt?: string | null
  lastActivityAt: string | null
  groupIds: string[]
  groupNames: string[]
  rootPartId: string | null
  rootReleaseId: string | null
  permissions: string[]
  roleKey: string | null
  partCount?: number | null
  fileCount: number
  openThreads: number
  processingState?: ProjectViewProcessingState
}

/** CAD conversion, reported beside the name in the lists only (R23-26 / R23-54). */
export type ProjectViewProcessingState = 'processing' | 'failed' | null

function processingState(value: unknown): ProjectViewProcessingState {
  return value === 'processing' || value === 'failed' ? value : null
}

function projectStatus(value: unknown): ProjectViewProject['status'] {
  return value === 'archived' || value === 'creating' ? value : 'active'
}

export interface ProjectViewPart {
  source?: PartCatalogItemWire
  id: string
  projectId: string
  projectName: string
  name: string
  number: string | null
  revision: string | null
  currentReleaseId: string | null
  releaseNodeId: string | null
  updatedAt: string | null
  parentPartId: string | null
  parentName: string
  kind: 'part' | 'subassembly'
  unplaced: boolean
  fileNames: string[]
  fileIds: string[]
  processingState?: ProjectViewProcessingState
  occurrenceKey?: string
  occurrencePath?: string
  assemblyPath?: string[]
  depth?: number
  hasChildren?: boolean
  collapsed?: boolean
}

export interface ProjectViewDefinition {
  partId: string
  kind: 'part' | 'assembly'
  name: string
  number: string | null
  currentReleaseId: string | null
  revision: string | null
  releasedAt: string | null
  updatedAt: string | null
  archived: boolean
  unplaced: boolean
  memberFileCount: number | null
  fileNames: string[]
  fileIds: string[]
}

export interface ProjectViewPlacement {
  quantity: number
  usageId: string
  parentPartId: string
  childPartId: string
  occurrenceName: string | null
  referenceDesignator: string | null
  localTransform: number[]
  sortOrder: number
  rowVersion: number
  releaseNodeId: string | null
  childReleaseNodeId: string | null
}

export type ProjectViewFile = components['schemas']['app__schemas__versions__FileProjection']
export type ProjectViewPartSummary = components['schemas']['PartSummaryProjection']
export type ProjectViewStructure = components['schemas']['ProductStructureProjection'] & {
  guest_scope?: boolean
  roots?: readonly { part_id: string }[]
}

export interface ProjectViewProjectDetails {
  guestRootPartIds?: string[]
  projectId: string
  contentUpdatedAt?: string | null
  rootPartId: string
  structureVersion: string
  definitions: ProjectViewDefinition[]
  placements: ProjectViewPlacement[]
  parts: ProjectViewPart[]
  files: ProjectViewFile[]
}

export interface ProjectViewCatalogData {
  projects: ProjectViewProject[]
  activeProjects: ProjectViewProject[]
  archivedProjects: ProjectViewProject[]
  catalogParts: ProjectViewPart[]
  groups: ProjectViewGroup[]
  canCreateGroups: boolean
  serverFacets?: ProjectViewServerFacets
  archivedTotalCount?: number
  restarted: boolean
}

export type ProjectViewServerFacets = Required<components['schemas']['ProjectCatalogFacets']>

function projectViewOccurrenceRows(details: Pick<
  ProjectViewProjectDetails,
  'rootPartId' | 'definitions' | 'placements'
>) {
  const projection = occurrenceRows({
    rootPartId: details.rootPartId,
    definitions: details.definitions,
    usages: details.placements.map((placement) => ({
      quantity: placement.quantity,
      usageId: placement.usageId,
      parentAssemblyPartId: placement.parentPartId,
      childPartId: placement.childPartId,
      occurrenceName: placement.occurrenceName,
      referenceDesignator: placement.referenceDesignator,
      localTransform: placement.localTransform,
      sortOrder: placement.sortOrder,
      rowVersion: placement.rowVersion,
    })),
  })
  if ('error' in projection) {
    throw new Error(`The project structure could not be expanded (${projection.error.code}).`)
  }
  return projection.rows
}

export type ProjectViewRowModel =
  | { kind: 'band'; key: string; label: string; count: number }
  | { kind: 'project'; key: string; project: ProjectViewProject }

export function normalizeProjectViewProject(
  source: ProjectCatalogItemWire,
  groups: ProjectViewGroup[],
): ProjectViewProject {
  const memberships = groups.filter((group) => group.projectIds.includes(source.id))
  return {
    source,
    id: source.id,
    name: displayProjectIdentity(source.name),
    number: source.project_number?.trim() || null,
    description: source.description ?? null,
    status: projectStatus(source.status),
    revision: source.assembly_revision_number == null
      ? null
      : String(source.assembly_revision_number),
    createdAt: source.created_at,
    updatedAt: source.updated_at,
    contentUpdatedAt: source.content_updated_at ?? null,
    lastActivityAt: source.last_activity_at ?? null,
    groupIds: memberships.map((group) => group.id),
    groupNames: memberships.map((group) => projectViewGroupLabel(group, groups)),
    rootPartId: source.root_part_id ?? null,
    rootReleaseId: source.root_current_release_id ?? null,
    permissions: source.current_user_permissions ?? [],
    roleKey: source.current_user_role_key ?? null,
    partCount: source.part_count ?? null,
    fileCount: source.file_count,
    openThreads: source.open_threads,
    processingState: processingState(source.processing_state),
  }
}

export function normalizeProjectViewCatalogPart(source: PartCatalogItemWire): ProjectViewPart {
  return {
    source,
    id: source.part_id,
    projectId: source.project_id,
    projectName: displayProjectIdentity(source.project_name),
    name: source.name,
    number: source.part_number?.trim() || null,
    revision: source.part_revision_number == null ? null : String(source.part_revision_number),
    currentReleaseId: source.current_release_id ?? null,
    releaseNodeId: null,
    updatedAt: source.content_updated_at ?? null,
    parentPartId: null,
    parentName: EMPTY_DISPLAY,
    kind: source.kind === 'assembly' ? 'subassembly' : 'part',
    unplaced: source.status === 'unplaced',
    fileNames: [],
    fileIds: [],
    processingState: processingState(source.processing_state),
  }
}

export function normalizeProjectViewDetails(
  project: ProjectViewProject,
  structure: ProjectViewStructure,
  summaries: ProjectViewPartSummary[],
  files: ProjectViewFile[],
  contentUpdatedAt?: string | null,
  partContentUpdatedAt?: Record<string, string | null>,
  partProcessingState?: Record<string, string>,
): ProjectViewProjectDetails {
  const summariesById = new Map(summaries.map((part) => [part.id, part]))
  const definitionsById = new Map(structure.definitions.map((part) => [part.part_id, part]))
  const pinsByUsage = new Map(structure.pins.map((pin) => [pin.usage_id, pin]))
  const definitions = structure.definitions.map((definition): ProjectViewDefinition => {
    const summary = summariesById.get(definition.part_id)
    return {
      partId: definition.part_id,
      kind: definition.kind,
      name: definition.name,
      number: definition.part_number?.trim() || null,
      currentReleaseId: definition.current_release_id ?? summary?.current_release_id ?? null,
      revision: definition.revision_number == null ? null : String(definition.revision_number),
      releasedAt: definition.released_at ?? null,
      updatedAt: partContentUpdatedAt
        ? Object.prototype.hasOwnProperty.call(partContentUpdatedAt, definition.part_id)
          ? partContentUpdatedAt[definition.part_id] ?? null
          : null
        : null,
      archived: definition.archived,
      unplaced: definition.unplaced,
      memberFileCount: definition.member_file_count ?? null,
      fileNames: summary?.members?.map((member) => member.file_name) ?? [],
      fileIds: summary?.members?.map((member) => member.file_id) ?? [],
    }
  })
  const placements = structure.usages.map((usage): ProjectViewPlacement => {
    const pin = pinsByUsage.get(usage.usage_id)
    return {
      usageId: usage.usage_id,
      parentPartId: usage.parent_assembly_part_id,
      childPartId: usage.child_part_id,
      occurrenceName: usage.occurrence_name ?? null,
      referenceDesignator: usage.reference_designator ?? null,
      localTransform: usage.local_transform,
      sortOrder: usage.sort_order,
      rowVersion: usage.row_version,
      quantity: usage.quantity,
      releaseNodeId: pin?.release_node_id ?? null,
      childReleaseNodeId: pin?.child_release_node_id ?? null,
    }
  })
  const parentIds = new Map<string, string>()
  for (const placement of placements) {
    if (!parentIds.has(placement.childPartId)) {
      parentIds.set(placement.childPartId, placement.parentPartId)
    }
  }
  const parts = definitions
    .filter((definition) => (structure.guest_scope || definition.partId !== structure.root_part_id) && !definition.archived)
    .map((definition): ProjectViewPart => {
      const parentPartId = parentIds.get(definition.partId)
        ?? (structure.guest_scope ? null : summariesById.get(definition.partId)?.parent_part_id)
        ?? null
      const parent = parentPartId ? definitionsById.get(parentPartId) : null
      const placement = placements.find((candidate) => candidate.childPartId === definition.partId)
      return {
        id: definition.partId,
        projectId: project.id,
        projectName: project.name,
        name: definition.name,
        number: definition.number,
        revision: definition.revision,
        currentReleaseId: definition.currentReleaseId,
        releaseNodeId: placement?.childReleaseNodeId ?? null,
        updatedAt: definition.updatedAt,
        parentPartId,
        parentName: parent?.name ?? project.name,
        kind: definition.kind === 'assembly' ? 'subassembly' : 'part',
        unplaced: definition.unplaced,
        fileNames: definition.fileNames,
        fileIds: definition.fileIds,
        processingState: processingState(partProcessingState?.[definition.partId]),
      }
    })

  const projectedOccurrences = projectViewOccurrenceRows({
    rootPartId: structure.root_part_id,
    definitions,
    placements,
  })
  const visiblePartIds = new Set(parts.map((part) => part.id))
  if (projectedOccurrences.some((occurrence) => (
    occurrence.partId !== structure.root_part_id && !visiblePartIds.has(occurrence.partId)
  ))) {
    throw new Error('The project structure referenced a Part definition that was unavailable.')
  }

  return {
    projectId: project.id,
    ...(structure.guest_scope ? { guestRootPartIds: [...new Set(structure.roots?.map((root) => root.part_id) ?? [structure.root_part_id])] } : {}),
    rootPartId: structure.root_part_id,
    structureVersion: structure.structure_version,
    definitions,
    placements,
    parts,
    files,
    contentUpdatedAt: contentUpdatedAt ?? null,
  }
}

function nestedPart(
  details: ProjectViewProjectDetails,
  partId: string,
): ProjectViewPart {
  const part = details.parts.find((candidate) => candidate.id === partId)
  if (!part) throw new Error('The project structure referenced a Part definition that was unavailable.')
  return part
}

/** Expands Product Structure usages into visible Parts rows. A reused definition
 * appears once for every reachable usage path; the root master assembly stays
 * out of the catalogue. Invalid, cyclic, or over-bound structures reject the
 * project detail read instead of looking like an empty or complete tree. */
export function buildProjectViewPartOccurrences(
  details: ProjectViewProjectDetails,
  collapsedKeys: ReadonlySet<string> = new Set(),
): ProjectViewPart[] {
  if (details.guestRootPartIds?.length) {
    return details.guestRootPartIds.flatMap((rootPartId) => {
      const root = nestedPart(details, rootPartId)
      const prefix = `shared:${rootPartId}:`
      const rootKey = `${prefix}${ROOT_OCCURRENCE_KEY}`
      const collapsed = collapsedKeys.has(rootKey)
      const hasChildren = details.placements.some((placement) => placement.parentPartId === rootPartId)
      const children = collapsed ? [] : buildProjectViewPartOccurrences(
        { ...details, rootPartId, guestRootPartIds: undefined },
        new Set([...collapsedKeys].filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length))),
      ).map((child) => ({
        ...child, occurrenceKey: `${prefix}${child.occurrenceKey}`, depth: (child.depth ?? 0) + 1,
        parentName: child.parentPartId === rootPartId ? root.name : child.parentName,
      }))
      return [{ ...root, parentPartId: null, parentName: 'Shared node', occurrenceKey: rootKey,
        occurrencePath: ROOT_OCCURRENCE_KEY, depth: 0, hasChildren, collapsed }, ...children]
    })
  }
  const occurrences = projectViewOccurrenceRows(details)

  const occurrencesByParent = new Map<string, typeof occurrences>()
  for (const occurrence of occurrences) {
    if (!occurrence.parentKey) continue
    const siblings = occurrencesByParent.get(occurrence.parentKey)
    if (siblings) siblings.push(occurrence)
    else occurrencesByParent.set(occurrence.parentKey, [occurrence])
  }
  const pinsByUsage = new Map(details.placements.map((placement) => [placement.usageId, placement]))
  const rows: ProjectViewPart[] = []
  const walk = (parentKey: string, parentPartId: string, depth: number) => {
    for (const occurrence of occurrencesByParent.get(parentKey) ?? []) {
      const source = nestedPart(details, occurrence.partId)
      const placement = occurrence.usageId ? pinsByUsage.get(occurrence.usageId) : undefined
      const hasChildren = (occurrencesByParent.get(occurrence.key)?.length ?? 0) > 0
      const collapsed = hasChildren && collapsedKeys.has(occurrence.key)
      rows.push({
        ...source,
        releaseNodeId: placement?.childReleaseNodeId ?? source.releaseNodeId,
        parentPartId,
        parentName: parentPartId === details.rootPartId
          ? source.projectName
          : nestedPart(details, parentPartId).name,
        occurrenceKey: occurrence.key,
        occurrencePath: occurrence.key,
        depth,
        hasChildren,
        collapsed,
      })
      if (!collapsed) walk(occurrence.key, occurrence.partId, depth + 1)
    }
  }
  walk(ROOT_OCCURRENCE_KEY, details.rootPartId, 0)
  return rows
}

export function buildProjectViewRows(
  projects: ProjectViewProject[],
  groups: ProjectViewGroup[],
  groupBy: ProjectViewGroupBy,
): ProjectViewRowModel[] {
  if (groupBy === 'none') {
    return projects.map((project) => ({ kind: 'project', key: project.id, project }))
  }

  const rows: ProjectViewRowModel[] = []
  const addBand = (key: string, label: string, members: ProjectViewProject[]) => {
    if (!members.length) return
    rows.push({ kind: 'band', key: `band:${key}`, label, count: members.length })
    rows.push(...members.map((project) => ({
      kind: 'project' as const,
      key: `${key}:${project.id}`,
      project,
    })))
  }

  for (const group of groups) {
    addBand(group.id, projectViewGroupLabel(group, groups), projects.filter((project) => project.groupIds.includes(group.id)))
  }
  addBand('ungrouped', 'Ungrouped', projects.filter((project) => project.groupIds.length === 0))
  return rows
}

export function formatProjectViewRelativeTime(
  value: string | null | undefined,
  now = Date.now(),
): string {
  if (!value) return EMPTY_DISPLAY
  const then = Date.parse(value)
  if (!Number.isFinite(then)) return EMPTY_DISPLAY
  const elapsed = Math.max(0, now - then)
  const minute = 60_000
  const hour = 60 * minute
  const day = 24 * hour
  if (elapsed < minute) return 'Just now'
  if (elapsed < hour) return `${Math.floor(elapsed / minute)}m ago`
  if (elapsed < day) return `${Math.floor(elapsed / hour)}h ago`
  if (elapsed < 2 * day) return 'Yesterday'
  if (elapsed < 30 * day) return `${Math.floor(elapsed / day)} d ago`
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    year: new Date(then).getFullYear() === new Date(now).getFullYear() ? undefined : 'numeric',
  }).format(new Date(then))
}
