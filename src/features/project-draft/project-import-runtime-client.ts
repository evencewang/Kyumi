import {
  createCommandTransport,
  createSupabaseTransportAuthPort,
  type CommandTransport,
  type TransportFailure,
} from '@/features/_shared'
import type { components } from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

type Wire = components['schemas']
/**
 * The create body: `starting_revision` is the route's own default at 1, so
 * only another number is named (the node create body's precedent).
 */
type CreateProjectBody =
  Omit<Wire['CreateProjectCommand'], 'starting_revision'>
  & { starting_revision?: Wire['CreateProjectCommand']['starting_revision'] }

/** The uploaded draft file the master takes on Rev 1 (R66, R67). */
export interface ProjectInitialFile {
  draftId: string
  draftFileId: string
}

/** A related file's kinds (R336), as the server names them. */
export type ProjectRelatedFileClassification =
  Wire['InitialRelatedProjectFile']['classification']

/** A related file uploaded through the project draft, with its kind (batch 03, 03h). */
export interface ProjectRelatedFile extends ProjectInitialFile {
  classification: NonNullable<ProjectRelatedFileClassification>
}

/**
 * Where a new project stands (R286, R292): importing its STEP, failed to, or
 * a normal project. The wire is contract §4.1 as the orchestrator fixed it.
 */
export interface ProjectImportProjection {
  id: string
  status: 'creating' | 'active' | 'archived'
  importState: 'importing' | 'failed' | null
  /** The master part, whose Revision 1 takes the imported model; null when the answer names none. */
  rootPartId: string | null
}

export class ProjectImportRuntimeError extends Error {
  readonly code: string
  readonly status: number | null
  readonly certainty: 'definite' | 'uncertain'

  constructor(failure: Pick<TransportFailure, 'message' | 'code' | 'status' | 'certainty'>) {
    super(failure.message)
    this.name = 'ProjectImportRuntimeError'
    this.code = failure.code
    this.status = failure.status
    this.certainty = failure.certainty
  }
}

/** The server's refusal of a name another project of the org holds (R188). */
export function isProjectNameConflict(error: unknown): boolean {
  return error instanceof ProjectImportRuntimeError && error.code === 'PROJECT_NAME_CONFLICT'
}

function defaultTransport(): CommandTransport {
  return createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: createSupabaseTransportAuthPort(),
  })
}

function initialFileWire(file: ProjectInitialFile | null) {
  return file ? { draft_id: file.draftId, draft_file_id: file.draftFileId } : null
}

function projection(value: unknown): ProjectImportProjection {
  const wire = value as {
    id?: unknown
    status?: unknown
    import_state?: unknown
    root_part_id?: unknown
  } | null
  if (!wire || typeof wire.id !== 'string'
    || (wire.status !== 'creating' && wire.status !== 'active' && wire.status !== 'archived')) {
    throw new ProjectImportRuntimeError({
      message: 'The project service returned an unexpected result.',
      code: 'invalid_response',
      status: null,
      certainty: 'uncertain',
    })
  }
  return {
    id: wire.id,
    status: wire.status,
    importState: wire.import_state === 'importing' || wire.import_state === 'failed'
      ? wire.import_state
      : null,
    // Read leniently: a missing or malformed master part costs only the
    // landing in the model, never the project.
    rootPartId: typeof wire.root_part_id === 'string' && wire.root_part_id.length > 0
      ? wire.root_part_id
      : null,
  }
}

export async function createProjectWithImportRuntime(
  input: {
    organizationId: string
    name: string
    projectNumber: string | null
    assemblyName: string
    initialFile: ProjectInitialFile | null
    /** The master's first revision number, 1 unless named (batch 03, 03h). */
    startingRevision?: number
    /** A PDF, PNG or JPG for the first revision beside the model (03h). */
    drawingFile?: ProjectInitialFile | null
    /** Related files on that revision; they need a model or a drawing (03h). */
    relatedFiles?: readonly ProjectRelatedFile[]
    operationId: string
  },
  transport: CommandTransport = defaultTransport(),
): Promise<ProjectImportProjection> {
  // The 03h keys go only when they say something, so a body without them is
  // the one sent before they existed (the server reads absent as default).
  const body: CreateProjectBody = {
    name: input.name,
    project_number: input.projectNumber,
    assembly_name: input.assemblyName,
    initial_file: initialFileWire(input.initialFile),
    ...(input.startingRevision !== undefined && input.startingRevision !== 1
      ? { starting_revision: input.startingRevision }
      : {}),
    ...(input.drawingFile ? { drawing_file: initialFileWire(input.drawingFile) } : {}),
    ...(input.relatedFiles && input.relatedFiles.length > 0
      ? {
          related_files: input.relatedFiles.map((file) => ({
            draft_id: file.draftId,
            draft_file_id: file.draftFileId,
            classification: file.classification,
          })),
        }
      : {}),
  }
  const result = await transport.request<unknown>({
    method: 'POST',
    path: `/organizations/${encodeURIComponent(input.organizationId)}/projects`,
    body,
    operationId: input.operationId,
    idempotencyKey: input.operationId,
  })
  if (!result.ok) throw new ProjectImportRuntimeError(result)
  return projection(result.data)
}

export async function fetchProjectImportRuntime(
  projectId: string,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<ProjectImportProjection> {
  const result = await transport.request<unknown>({
    method: 'GET',
    path: `/projects/${encodeURIComponent(projectId)}`,
    signal,
  })
  if (!result.ok) throw new ProjectImportRuntimeError(result)
  return projection(result.data)
}

/** Replace file (a new draft file) or Add later (null) after a failed import (R210). */
export async function importProjectFileRuntime(
  input: { projectId: string; initialFile: ProjectInitialFile | null; operationId: string },
  transport: CommandTransport = defaultTransport(),
): Promise<ProjectImportProjection> {
  const result = await transport.request<unknown>({
    method: 'POST',
    path: `/projects/${encodeURIComponent(input.projectId)}/import`,
    body: { initial_file: initialFileWire(input.initialFile) },
    operationId: input.operationId,
    idempotencyKey: input.operationId,
  })
  if (!result.ok) throw new ProjectImportRuntimeError(result)
  return projection(result.data)
}
