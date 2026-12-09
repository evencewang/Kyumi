import {
  createCommandTransport,
  createSupabaseTransportAuthPort,
  type CommandTransport,
  type TransportFailure,
} from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

import { PartRuntimeError } from './part-runtime-client'
import type { PartCommandIdentity } from './types'

/** The operations route's items (contract §4.1); the others answer 422. */
export type ManualStructureOperationItem =
  | {
      kind: 'place'
      usageId: string
      parentPartId: string
      childPartId: string
      occurrenceName?: string | null
      referenceDesignator?: string | null
      localTransform?: number[] | null
      sortOrder?: number | null
      /** The revision the new place shows; null follows the latest (R249, R250). */
      pinnedReleaseNodeId?: string | null
    }
  | {
      /** "Use revision…" on one place: a released revision, or null for Latest (R252). */
      kind: 'pin'
      usageId: string
      expectedRowVersion: number
      pinnedReleaseNodeId: string | null
    }
  | { kind: 'move'; usageId: string; destinationParentPartId: string; expectedRowVersion: number }
  | { kind: 'remove'; usageId: string; expectedRowVersion: number }

export interface ManualStructureAssemblyImpact {
  parentPartId: string
  directUsageEffectCount: number
  expandedOccurrenceCount: number | null
  outsideBranchOccurrenceCount: number | null
}

/**
 * What one remove takes (R112, R143, R243): at the node's last place the node,
 * the children that go with it, those that stay where they are also used, and
 * its drafts and open asks. The confirm sends it back with the remove.
 */
export interface ManualStructureRemoval {
  usageId: string
  isLastPlace: boolean
  childrenDeleted: number
  childrenKept: number
  drafts: number
  openAsks: number
}

export interface ManualStructureOperationPreview {
  planFingerprint: string
  structureVersion: string
  affectedParents: Array<{ parentPartId: string; expectedReleaseId: string | null }>
  assemblyImpacts: ManualStructureAssemblyImpact[]
  capturedUsageVersions: Record<string, number>
  insidePartIds: string[]
  outsideAncestorPartIds: string[]
  redactedOutsideCount: number | null
  requiredActions: string[]
  missingActions: string[]
  blockers: Array<{ code: string; partId: string | null; usageId: string | null }>
  impactRedactionStatus: 'none' | 'withheld'
  /** One per remove item; empty for the other items. */
  removals: ManualStructureRemoval[]
}

export type ManualStructureFocusKind =
  | 'preserve_origin'
  | 'parent'
  | 'usage'
  | 'catalog'
  | 'refetch'
  | 'occurrence'
  | 'occurrence_choices'

export interface ManualStructureFocus {
  kind: ManualStructureFocusKind
  partId: string | null
  usageId: string | null
  occurrencePath: string[] | null
  occurrencePaths: string[][]
}

export interface ManualStructureOperationResult {
  operationId: string
  state: 'completed' | 'conflicted' | 'terminated'
  structureVersion: string | null
  affectedDefinitionIds: string[]
  affectedParentIds: string[]
  affectedUsageIds: string[]
  errorCode: string | null
  focus: ManualStructureFocus | null
}

function defaultTransport(): CommandTransport {
  return createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: createSupabaseTransportAuthPort(),
  })
}

function failure(result: TransportFailure): PartRuntimeError {
  return new PartRuntimeError(result.message, result.code, result.certainty)
}

function invalidResponse(): never {
  throw new PartRuntimeError(
    'The Product Structure service returned an unexpected result.',
    'invalid_response',
  )
}

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function string(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function nullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string'
}

function count(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 0
}

function nullableCount(value: unknown): value is number | null {
  return value === null || count(value)
}

function stringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(string)
}

function occurrencePaths(value: unknown): value is string[][] {
  return Array.isArray(value) && value.every(stringArray)
}

function itemBody(item: ManualStructureOperationItem): Record<string, unknown> {
  switch (item.kind) {
    case 'place':
      return {
        kind: item.kind,
        usage_id: item.usageId,
        parent_part_id: item.parentPartId,
        child_part_id: item.childPartId,
        occurrence_name: item.occurrenceName,
        reference_designator: item.referenceDesignator,
        local_transform: item.localTransform,
        sort_order: item.sortOrder,
        pinned_release_node_id: item.pinnedReleaseNodeId ?? null,
      }
    case 'pin':
      return {
        kind: item.kind,
        usage_id: item.usageId,
        expected_row_version: item.expectedRowVersion,
        pinned_release_node_id: item.pinnedReleaseNodeId,
      }
    case 'move':
      return {
        kind: item.kind,
        usage_id: item.usageId,
        destination_parent_part_id: item.destinationParentPartId,
        expected_row_version: item.expectedRowVersion,
      }
    case 'remove':
      return { kind: item.kind, usage_id: item.usageId, expected_row_version: item.expectedRowVersion }
  }
}

function previewProjection(value: unknown): ManualStructureOperationPreview {
  if (!record(value)
    || !string(value.plan_fingerprint)
    || !string(value.structure_version)
    || !Array.isArray(value.affected_parents)
    || !Array.isArray(value.assembly_impacts)
    || !record(value.captured_usage_versions)
    || !stringArray(value.inside_part_ids)
    || !stringArray(value.outside_ancestor_part_ids)
    || !nullableCount(value.redacted_outside_count)
    || !stringArray(value.required_actions)
    || !stringArray(value.missing_actions)
    || !Array.isArray(value.blockers)
    || !['none', 'withheld'].includes(String(value.impact_redaction_status))
    || !Array.isArray(value.removals)) invalidResponse()

  const capturedUsageVersions: Record<string, number> = {}
  for (const [usageId, rowVersion] of Object.entries(value.captured_usage_versions)) {
    if (!string(usageId) || !count(rowVersion)) invalidResponse()
    capturedUsageVersions[usageId] = rowVersion
  }

  return {
    planFingerprint: value.plan_fingerprint,
    structureVersion: value.structure_version,
    affectedParents: value.affected_parents.map((entry) => {
      if (!record(entry)
        || !string(entry.parent_part_id)
        || !nullableString(entry.expected_release_id)) invalidResponse()
      return { parentPartId: entry.parent_part_id, expectedReleaseId: entry.expected_release_id }
    }),
    assemblyImpacts: value.assembly_impacts.map((entry) => {
      if (!record(entry)
        || !string(entry.parent_part_id)
        || !count(entry.direct_usage_effect_count)
        || !nullableCount(entry.expanded_occurrence_count)
        || !nullableCount(entry.outside_branch_occurrence_count)) invalidResponse()
      return {
        parentPartId: entry.parent_part_id,
        directUsageEffectCount: entry.direct_usage_effect_count,
        expandedOccurrenceCount: entry.expanded_occurrence_count,
        outsideBranchOccurrenceCount: entry.outside_branch_occurrence_count,
      }
    }),
    capturedUsageVersions,
    insidePartIds: value.inside_part_ids,
    outsideAncestorPartIds: value.outside_ancestor_part_ids,
    redactedOutsideCount: value.redacted_outside_count,
    requiredActions: value.required_actions,
    missingActions: value.missing_actions,
    blockers: value.blockers.map((entry) => {
      if (!record(entry)
        || !string(entry.code)
        || !(entry.part_id === undefined || nullableString(entry.part_id))
        || !(entry.usage_id === undefined || nullableString(entry.usage_id))) invalidResponse()
      return {
        code: entry.code,
        partId: entry.part_id ?? null,
        usageId: entry.usage_id ?? null,
      }
    }),
    impactRedactionStatus: value.impact_redaction_status as 'none' | 'withheld',
    removals: value.removals.map((entry) => {
      if (!record(entry)
        || !string(entry.usage_id)
        || typeof entry.is_last_place !== 'boolean'
        || !count(entry.children_deleted)
        || !count(entry.children_kept)
        || !count(entry.drafts)
        || !count(entry.open_asks)) invalidResponse()
      return {
        usageId: entry.usage_id,
        isLastPlace: entry.is_last_place,
        childrenDeleted: entry.children_deleted,
        childrenKept: entry.children_kept,
        drafts: entry.drafts,
        openAsks: entry.open_asks,
      }
    }),
  }
}

function focusProjection(value: unknown): ManualStructureFocus | null {
  if (value === null || value === undefined) return null
  if (!record(value)
    || !string(value.kind)
    || ![
      'preserve_origin', 'parent', 'usage', 'catalog', 'refetch',
      'occurrence', 'occurrence_choices',
    ].includes(value.kind)
    || !(value.part_id === undefined || nullableString(value.part_id))
    || !(value.usage_id === undefined || nullableString(value.usage_id))
    || !(value.occurrence_path === undefined || value.occurrence_path === null || stringArray(value.occurrence_path))
    || !(value.occurrence_paths === undefined || value.occurrence_paths === null || occurrencePaths(value.occurrence_paths))) invalidResponse()
  return {
    kind: value.kind as ManualStructureFocusKind,
    partId: value.part_id ?? null,
    usageId: value.usage_id ?? null,
    occurrencePath: value.occurrence_path ?? null,
    occurrencePaths: value.occurrence_paths ?? [],
  }
}

function operationResult(value: unknown): ManualStructureOperationResult {
  if (!record(value)
    || !string(value.operation_id)
    || !['completed', 'conflicted', 'terminated'].includes(String(value.state))
    || !(value.structure_version === undefined || nullableString(value.structure_version))
    || !(value.affected_definition_ids === undefined || stringArray(value.affected_definition_ids))
    || !(value.affected_parent_ids === undefined || stringArray(value.affected_parent_ids))
    || !(value.affected_usage_ids === undefined || stringArray(value.affected_usage_ids))
    || !(value.error_code === undefined || nullableString(value.error_code))) invalidResponse()
  return {
    operationId: value.operation_id,
    state: value.state as ManualStructureOperationResult['state'],
    structureVersion: value.structure_version ?? null,
    affectedDefinitionIds: value.affected_definition_ids ?? [],
    affectedParentIds: value.affected_parent_ids ?? [],
    affectedUsageIds: value.affected_usage_ids ?? [],
    errorCode: value.error_code ?? null,
    focus: focusProjection(value.focus),
  }
}

export async function previewManualStructureOperationRuntime(
  input: {
    projectId: string
    items: readonly ManualStructureOperationItem[]
    occurrenceContext?: readonly string[] | null
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<ManualStructureOperationPreview> {
  const body = {
    items: input.items.map(itemBody),
    occurrence_context: input.occurrenceContext ?? null,
  }
  const result = await transport.request<unknown, typeof body>({
    method: 'POST',
    path: `/projects/${encodeURIComponent(input.projectId)}/product-structure/operations/preview`,
    body,
    signal: input.signal,
  })
  if (!result.ok) throw failure(result)
  return previewProjection(result.data)
}

export async function executeManualStructureOperationRuntime(
  input: {
    projectId: string
    items: readonly ManualStructureOperationItem[]
    occurrenceContext?: readonly string[] | null
    preview: Pick<ManualStructureOperationPreview, 'planFingerprint' | 'structureVersion'>
      & { removals?: readonly ManualStructureRemoval[] }
    identity: PartCommandIdentity
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<ManualStructureOperationResult> {
  // A remove sends back what its confirm showed, beside the items, so the
  // plan fingerprint is unchanged (contract §4.1).
  const removals = input.preview.removals ?? []
  const body = {
    execution_contract: 'direct-v1' as const,
    items: input.items.map(itemBody),
    occurrence_context: input.occurrenceContext ?? null,
    plan_fingerprint: input.preview.planFingerprint,
    structure_version: input.preview.structureVersion,
    ...(removals.length > 0 ? {
      removals: removals.map((removal) => ({
        usage_id: removal.usageId,
        is_last_place: removal.isLastPlace,
        children_deleted: removal.childrenDeleted,
        children_kept: removal.childrenKept,
        drafts: removal.drafts,
        open_asks: removal.openAsks,
      })),
    } : {}),
  }
  const result = await transport.request<unknown, typeof body>({
    method: 'POST',
    path: `/projects/${encodeURIComponent(input.projectId)}/product-structure/operations`,
    body,
    operationId: input.identity.operationId,
    idempotencyKey: input.identity.idempotencyKey,
    signal: input.signal,
  })
  if (!result.ok) throw failure(result)
  return operationResult(result.data)
}

