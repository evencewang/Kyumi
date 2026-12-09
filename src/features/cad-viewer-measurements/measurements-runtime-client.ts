/**
 * The kept measurements routes (card 6.3; design D8, 28.4A, R2-8A, R3-9A):
 * `GET` and `PUT /v1/files/{file_version_id}/cad-measurements`, the person's
 * whole list on one file version, tagged with the lab bundle id it was made on.
 * The host passes the identity-bound `CommandTransport` the rest of the
 * viewer uses; the server takes the person and organisation from the sign-in.
 */
import {
  createCommandTransport,
  createSubjectBoundSupabaseTransportAuthPort,
  type CommandTransport,
  type components,
  type TransportFailure,
} from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

export type CadKeptMeasurementsWire = components['schemas']['CadKeptMeasurements']
export type CadKeptMeasurementsSaveWire = components['schemas']['CadKeptMeasurementsSave']

/** The two calls the measurements service makes; the app's live one is `createCadMeasurementsRuntime`. */
export interface CadMeasurementsRuntime {
  read(input: { signal?: AbortSignal }): Promise<CadKeptMeasurementsWire>
  write(input: { body: CadKeptMeasurementsSaveWire; signal?: AbortSignal }): Promise<CadKeptMeasurementsWire>
}

/**
 * A refused or failed call, with the server's code and status: a body the route refuses (a bad bundle id, over 50
 * records, over 256 KiB) is 422 `invalid_request`; another organisation's file version is 404 `RESOURCE_NOT_FOUND`.
 */
export class CadMeasurementsError extends Error {
  readonly code: string
  readonly status: number | null
  constructor(failure: Pick<TransportFailure, 'message' | 'code' | 'status'>) {
    super(failure.message)
    this.name = 'CadMeasurementsError'
    this.code = failure.code
    this.status = failure.status
  }
}

function answer(value: unknown, fileVersionId: string): CadKeptMeasurementsWire {
  const record = value && typeof value === 'object' ? value as Partial<CadKeptMeasurementsWire> : null
  if (!record || record.fileVersionId !== fileVersionId
    || (record.measurements !== undefined && !Array.isArray(record.measurements))) {
    throw new CadMeasurementsError({
      message: 'The measurements service returned an unexpected result.',
      code: 'invalid_response',
      status: null,
    })
  }
  return record as CadKeptMeasurementsWire
}

export function createCadMeasurementsRuntime(input: {
  fileVersionId: string
  /**
   * The person the viewer opened for (CC89): every call is signed only while that person is the session's, so a
   * sign-in as someone else in another tab never writes this History into their row.
   */
  userId: string
  transport?: CommandTransport
}): CadMeasurementsRuntime {
  const transport = input.transport ?? createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: createSubjectBoundSupabaseTransportAuthPort(input.userId),
  })
  const path = `/files/${encodeURIComponent(input.fileVersionId)}/cad-measurements`
  return {
    read: async ({ signal }) => {
      const result = await transport.request<CadKeptMeasurementsWire>({ method: 'GET', path, signal })
      if (!result.ok) throw new CadMeasurementsError(result)
      return answer(result.data, input.fileVersionId)
    },
    write: async ({ body, signal }) => {
      const result = await transport.request<CadKeptMeasurementsWire, CadKeptMeasurementsSaveWire>({
        method: 'PUT', path, body, signal,
      })
      if (!result.ok) throw new CadMeasurementsError(result)
      return answer(result.data, input.fileVersionId)
    },
  }
}
