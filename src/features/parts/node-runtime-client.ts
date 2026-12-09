import {
  createCommandTransport,
  createSupabaseTransportAuthPort,
  type CommandTransport,
  type components,
  type TransportFailure,
} from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

/**
 * The create command's own body, as the regenerated client carries it. Nothing
 * here is typed by hand: the keys, the slots and the six classifications are
 * the served route's (R334, R336, R338).
 *
 * `starting_revision` and the deprecated one-file `file` are the two the body
 * leaves out. The first is the route's own default at 1, so only another number
 * is named; the second is never sent, `files` having replaced it.
 */
type CreateNodeCommand = components['schemas']['CreateNodeCommand']
type CreateNodeBody =
  Omit<CreateNodeCommand, 'starting_revision' | 'file'>
  & { starting_revision?: CreateNodeCommand['starting_revision'] }

/** The node kinds a person creates; the master comes from the project. */
export type NodeKindInput = CreateNodeCommand['kind']
export type NodeFileSlot = components['schemas']['NodeFileBody']['slot']
/** The kind a related file is filed under, as the command's own row names it. */
export type NodeRelatedClassification =
  components['schemas']['NodeRelatedFileBody']['classification']

/**
 * What the create and edit routes answer: the tree read's own row, and on
 * create the new placement (contract §4.1). A component's kind reads
 * `assembly`, as the tree says.
 */
export type NodeProjectionWire = components['schemas']['NodeProjection']
type EditPartPlacementCommand = components['schemas']['EditPartPlacementCommand']
export type EditPartPlacementResult = components['schemas']['EditPartPlacementResult']

export interface EditPartPlacementInput {
  partId: string
  usageId: string
  operationId: string
  body: EditPartPlacementCommand
}

export interface CreateNodeInput {
  projectId: string
  parentPartId: string
  kind: NodeKindInput
  name: string
  partNumber: string | null
  /**
   * The node's own files, at most one per slot and model first (R338). An empty
   * slot sends no key at all.
   */
  files?: readonly { slot: NodeFileSlot; fileVersionId: string }[]
  /** The number the node is born at (R334), sent only when it is not 1. */
  startingRevision?: number | null
  /**
   * The related files the node is born with (R336), each an uploaded file
   * version and the kind it is filed under. Left out when there is none.
   */
  related?: readonly { fileVersionId: string; classification: NodeRelatedClassification }[]
  operationId: string
}

export interface UpdateNodeInput {
  partId: string
  name: string
  partNumber: string | null
  operationId: string
}

export class NodeRuntimeError extends Error {
  readonly kind: TransportFailure['kind']
  readonly code: string
  readonly status: number | null
  readonly certainty: 'definite' | 'uncertain'
  /** What the refusal was about, such as the file version and slot it names. */
  readonly details: unknown

  constructor(failure: TransportFailure) {
    super(failure.message)
    this.name = 'NodeRuntimeError'
    this.kind = failure.kind
    this.code = failure.code
    this.status = failure.status
    this.certainty = failure.certainty
    this.details = failure.details
  }
}

/** The server's refusal of a number another live node of the project holds. */
export function isPartNumberTaken(error: unknown): boolean {
  return error instanceof NodeRuntimeError && error.code.toLowerCase() === 'part_number_taken'
}

function defaultTransport(): CommandTransport {
  return createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: createSupabaseTransportAuthPort(),
  })
}

function requireNode(value: unknown): NodeProjectionWire {
  const node = value as Partial<NodeProjectionWire> | null
  if (!node || typeof node !== 'object' || typeof node.id !== 'string' || typeof node.name !== 'string') {
    throw new NodeRuntimeError({
      ok: false,
      kind: 'invalid_response',
      code: 'invalid_response',
      message: 'The node service returned an unexpected result.',
      status: null,
      requestId: null,
      details: null,
      certainty: 'uncertain',
    })
  }
  return node as NodeProjectionWire
}

export async function createNodeRuntime(
  input: CreateNodeInput,
  transport: CommandTransport = defaultTransport(),
): Promise<NodeProjectionWire> {
  const body: CreateNodeBody = {
    parent_part_id: input.parentPartId,
    kind: input.kind,
    name: input.name,
    part_number: input.partNumber,
    ...(input.files && input.files.length > 0
      ? {
          files: input.files.map((file) => ({
            slot: file.slot,
            file_version_id: file.fileVersionId,
          })),
        }
      : {}),
    ...(input.startingRevision == null ? {} : { starting_revision: input.startingRevision }),
    ...(input.related && input.related.length > 0
      ? {
          related: input.related.map((row) => ({
            file_version_id: row.fileVersionId,
            classification: row.classification,
          })),
        }
      : {}),
  }
  const result = await transport.request<unknown, CreateNodeBody>({
    method: 'POST',
    path: `/projects/${encodeURIComponent(input.projectId)}/nodes`,
    body,
    operationId: input.operationId,
    idempotencyKey: input.operationId,
  })
  if (!result.ok) throw new NodeRuntimeError(result)
  return requireNode(result.data)
}

export async function updateNodeRuntime(
  input: UpdateNodeInput,
  transport: CommandTransport = defaultTransport(),
): Promise<NodeProjectionWire> {
  const result = await transport.request<unknown>({
    method: 'PATCH',
    path: `/parts/${encodeURIComponent(input.partId)}`,
    body: { name: input.name, part_number: input.partNumber },
    operationId: input.operationId,
    idempotencyKey: input.operationId,
  })
  if (!result.ok) throw new NodeRuntimeError(result)
  return requireNode(result.data)
}

export async function editPartPlacementRuntime(
  input: EditPartPlacementInput,
  transport: CommandTransport = defaultTransport(),
): Promise<EditPartPlacementResult> {
  const result = await transport.request<EditPartPlacementResult, EditPartPlacementCommand>({
    method: 'PATCH',
    path: `/parts/${encodeURIComponent(input.partId)}/placements/${encodeURIComponent(input.usageId)}`,
    body: input.body,
    operationId: input.operationId,
    idempotencyKey: input.operationId,
  })
  if (!result.ok) throw new NodeRuntimeError(result)
  const value: unknown = result.data
  const invalid = () => { throw new NodeRuntimeError({
    ok: false, kind: 'invalid_response', code: 'invalid_response',
    message: 'The placement service returned an unexpected result.',
    status: result.status, requestId: result.requestId, details: null, certainty: 'uncertain',
  }) }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid()
  const response = value as Record<string, unknown>
  const part = response.part as Record<string, unknown> | null
  const usage = response.usage as Record<string, unknown> | null
  const decimal = (token: unknown) => typeof token === 'string' && /^[1-9][0-9]{0,18}$/.test(token)
  if (typeof response.changed !== 'boolean'
    || response.operation_id !== input.operationId
    || typeof response.structure_version !== 'string' || !response.structure_version
    || !part || typeof part !== 'object' || Array.isArray(part)
    || part.part_id !== input.partId || !decimal(part.identity_version)
    || typeof part.name !== 'string'
    || !(part.part_number === null || typeof part.part_number === 'string')
    || !usage || typeof usage !== 'object' || Array.isArray(usage)
    || usage.usage_id !== input.usageId || usage.child_part_id !== input.partId
    || usage.parent_assembly_part_id !== input.body.parent_assembly_part_id
    || !Number.isInteger(usage.quantity) || (usage.quantity as number) < 1
    || (usage.quantity as number) > 2147483647
    || !Number.isInteger(usage.row_version) || (usage.row_version as number) < 1
    || !Array.isArray(usage.local_transform)
    || !usage.local_transform.every((entry: unknown) => typeof entry === 'number' && Number.isFinite(entry))
    || !Number.isInteger(usage.sort_order) || (usage.sort_order as number) < 0
    || !Number.isInteger(usage.open_issue_count) || (usage.open_issue_count as number) < 0
    || !Number.isInteger(usage.open_blocker_count) || (usage.open_blocker_count as number) < 0
    || !(usage.occurrence_name == null || typeof usage.occurrence_name === 'string')
    || !(usage.reference_designator == null || typeof usage.reference_designator === 'string')
    || !(usage.pinned_release_node_id === null || typeof usage.pinned_release_node_id === 'string')
    || !(usage.shown_release_node_id === null || typeof usage.shown_release_node_id === 'string')
    || !(usage.shown_revision_number === null || Number.isInteger(usage.shown_revision_number))) return invalid()
  return result.data
}
