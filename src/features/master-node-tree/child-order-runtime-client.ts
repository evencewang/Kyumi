import {
  createCommandTransport,
  createSupabaseTransportAuthPort,
  type CommandTransport,
  type TransportFailure,
} from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

/**
 * The project's shared child orders (01f-order): per parent definition, its
 * child usage ids in the order a project editor arranged them. A parent with
 * no entry keeps its assembly order.
 */
export type MasterNodeTreeChildOrders = Readonly<Record<string, readonly string[]>>

class MasterNodeTreeChildOrderRuntimeError extends Error {
  readonly status: number | null

  constructor(message: string, status: number | null) {
    super(message)
    this.name = 'MasterNodeTreeChildOrderRuntimeError'
    this.status = status
  }
}

function defaultTransport(): CommandTransport {
  return createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: createSupabaseTransportAuthPort(),
  })
}

function invalid(): MasterNodeTreeChildOrderRuntimeError {
  return new MasterNodeTreeChildOrderRuntimeError('The saved child order is invalid.', 500)
}

function parseOrder(value: unknown): { parentPartId: string; usageIds: string[] } {
  const record = value as { parent_part_id?: unknown; usage_ids?: unknown } | null
  if (!record || typeof record.parent_part_id !== 'string' || !Array.isArray(record.usage_ids)
    || !record.usage_ids.every((usageId) => typeof usageId === 'string')) {
    throw invalid()
  }
  return { parentPartId: record.parent_part_id, usageIds: record.usage_ids as string[] }
}

function runtimeFailure(failure: TransportFailure): MasterNodeTreeChildOrderRuntimeError {
  return new MasterNodeTreeChildOrderRuntimeError(failure.message, failure.status)
}

function ordersPath(projectId: string): string {
  return `/projects/${encodeURIComponent(projectId)}/mnt-child-orders`
}

function orderPath(projectId: string, parentPartId: string): string {
  return `${ordersPath(projectId)}/${encodeURIComponent(parentPartId)}`
}

export async function fetchMasterNodeTreeChildOrders(
  projectId: string,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<MasterNodeTreeChildOrders> {
  const result = await transport.request<unknown>({
    method: 'GET',
    path: ordersPath(projectId),
    signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  const orders = (result.data as { orders?: unknown } | null)?.orders
  if (!Array.isArray(orders)) throw invalid()
  return Object.fromEntries(orders.map(parseOrder).map(({ parentPartId, usageIds }) => [
    parentPartId,
    usageIds,
  ]))
}

/** Replaces one parent's whole order (project editors, `part.move`). */
export async function putMasterNodeTreeChildOrder(
  projectId: string,
  parentPartId: string,
  usageIds: readonly string[],
  transport: CommandTransport = defaultTransport(),
): Promise<readonly string[]> {
  if (usageIds.length === 0) {
    throw new MasterNodeTreeChildOrderRuntimeError('A child order needs at least one child.', 400)
  }
  const result = await transport.request<unknown, { usage_ids: readonly string[] }>({
    method: 'PUT',
    path: orderPath(projectId, parentPartId),
    body: { usage_ids: usageIds },
  })
  if (!result.ok) throw runtimeFailure(result)
  return parseOrder(result.data).usageIds
}

/** Back to assembly order ("Reset to assembly order"). */
export async function deleteMasterNodeTreeChildOrder(
  projectId: string,
  parentPartId: string,
  transport: CommandTransport = defaultTransport(),
): Promise<void> {
  const result = await transport.request<unknown>({
    method: 'DELETE',
    path: orderPath(projectId, parentPartId),
  })
  if (!result.ok) throw runtimeFailure(result)
}
