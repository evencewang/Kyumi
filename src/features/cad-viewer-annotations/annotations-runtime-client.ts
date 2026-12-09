/**
 * The CAD annotations routes (card 7.3; design D8, 28.3A, 29.3A, R3-10A, PK6 A): GD&T frames, datums, texts,
 * surface finishes and welds of one file version, shared with everyone who may read the file.
 *   GET    /v1/files/{fv}/cad-annotations          the items, each with `id`, `version` and who saved it
 *   PUT    /v1/files/{fv}/cad-annotations/{id}     `{record, expectedVersion?}`; 409 `cad_annotation_conflict`
 *                                                   with `details.currentVersion` when someone saved it since
 *   DELETE /v1/files/{fv}/cad-annotations/{id}     `{expectedVersion}`; 404 when gone already, 409 as above
 * and `cad_annotations.changed.v1` on the project stream for every save and removal.
 */
import {
  createCommandTransport,
  createSubjectBoundSupabaseTransportAuthPort,
  runProjectEventStream,
  type CommandTransport,
  type components,
  type DomainEventEnvelopeV1,
  type TransportAuthPort,
  type TransportFailure,
} from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

export type CadAnnotationWire = components['schemas']['CadAnnotationView']
export type CadAnnotationsWire = components['schemas']['CadAnnotationsV1']

/** A refused or failed call, with the server's code, status and details (`currentVersion` on a conflict). */
export class CadAnnotationsError extends Error {
  readonly code: string
  readonly status: number | null
  readonly details: unknown
  constructor(failure: Pick<TransportFailure, 'message' | 'code' | 'status' | 'details'>) {
    super(failure.message)
    this.name = 'CadAnnotationsError'
    this.code = failure.code
    this.status = failure.status
    this.details = failure.details
  }
}

export interface CadAnnotationsRuntime {
  list(input: { signal?: AbortSignal }): Promise<CadAnnotationWire[]>
  save(input: { id: string; record: Record<string, unknown>; expectedVersion?: string | null }): Promise<CadAnnotationWire>
  remove(input: { id: string; expectedVersion: string }): Promise<void>
  /** `cad_annotations.changed.v1` for this file version; `onReconcile` after a gap or a fresh connection. */
  subscribe(handlers: { onChanged: (event: { annotationId: string; actorId: string | null }) => void; onReconcile: () => void }): () => void
}

export function createCadAnnotationsRuntime(input: {
  projectId: string
  fileVersionId: string
  /** The person the viewer opened for (CC89): calls are signed only while that person is the session's. */
  userId: string
  organizationId: string
  transport?: CommandTransport
  auth?: TransportAuthPort
  baseUrl?: string
}): CadAnnotationsRuntime {
  const auth = input.auth ?? createSubjectBoundSupabaseTransportAuthPort(input.userId)
  const transport = input.transport ?? createCommandTransport({ baseUrl: input.baseUrl ?? getBackendApiBaseUrl(), auth })
  const base = `/files/${encodeURIComponent(input.fileVersionId)}/cad-annotations`
  const item = (id: string) => `${base}/${encodeURIComponent(id)}`
  return {
    list: async ({ signal }) => {
      const result = await transport.request<CadAnnotationsWire>({ method: 'GET', path: base, signal })
      if (!result.ok) throw new CadAnnotationsError(result)
      return Array.isArray(result.data?.items) ? result.data.items : []
    },
    save: async ({ id, record, expectedVersion }) => {
      const result = await transport.request<CadAnnotationWire>({
        method: 'PUT', path: item(id), body: { record, ...(expectedVersion ? { expectedVersion } : {}) },
      })
      if (!result.ok) throw new CadAnnotationsError(result)
      return result.data
    },
    remove: async ({ id, expectedVersion }) => {
      const result = await transport.request<unknown>({ method: 'DELETE', path: item(id), body: { expectedVersion } })
      if (!result.ok) throw new CadAnnotationsError(result)
    },
    subscribe: ({ onChanged, onReconcile }) => {
      const controller = new AbortController()
      const onEvent = (event: DomainEventEnvelopeV1) => {
        if (event.event_type !== 'cad_annotations.changed.v1') return
        if (event.project_id != null && event.project_id !== input.projectId) return
        if (event.payload.file_version_id !== input.fileVersionId) return
        const annotationId = typeof event.payload.annotation_id === 'string' ? event.payload.annotation_id : event.aggregate_id
        onChanged({ annotationId, actorId: event.actor.id })
      }
      void runProjectEventStream({
        baseUrl: input.baseUrl ?? getBackendApiBaseUrl(),
        userId: input.userId,
        organizationId: input.organizationId,
        auth,
        signal: controller.signal,
        handlers: {
          onReady: (_cursor, meta) => { if (!meta?.resumed) onReconcile() },
          onEvent,
          onGap: () => { onReconcile() },
          onResyncRequired: () => { onReconcile() },
          onAccessRevoked: () => { onReconcile() },
        },
      })
      return () => controller.abort()
    },
  }
}
