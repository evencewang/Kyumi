import { useCallback, useEffect, useRef, useState } from 'react'

import { deleteProjectsRuntime } from '@/features/_shared'

import {
  createProjectWithImportRuntime,
  fetchProjectImportRuntime,
  importProjectFileRuntime,
  ProjectImportRuntimeError,
  type ProjectImportProjection,
  type ProjectInitialFile,
  type ProjectRelatedFile,
} from './project-import-runtime-client'

/** Where the wizard's Create stands once pressed (R140, R210, R286, R292). */
export type ProjectCreationPhase =
  | { kind: 'idle' }
  /** The create command is on its way; no project exists yet. */
  | { kind: 'creating' }
  /** The project exists as Importing and is read every second. */
  | { kind: 'importing'; projectId: string }
  /** The import failed: Replace file, Add later or Cancel (R210). */
  | { kind: 'failed'; projectId: string }
  /** A replace, an Add later or a Cancel on the project is on its way. */
  | { kind: 'sending'; projectId: string }
  /** The project has left Importing and the page is opening it; nothing is pressable. */
  | { kind: 'ready'; projectId: string }

export interface ProjectCreationInput {
  organizationId: string
  name: string
  projectNumber: string | null
  assemblyName: string
  initialFile: ProjectInitialFile | null
  /** The master's first revision number; absent reads 1 (batch 03, 03h). */
  startingRevision?: number
  /** The drawing for that revision, beside the model or alone (03h). */
  drawingFile?: ProjectInitialFile | null
  /** Related files on that revision, each with its kind (03h). */
  relatedFiles?: readonly ProjectRelatedFile[]
}

export interface ProjectCreationRuntime {
  create: typeof createProjectWithImportRuntime
  read: typeof fetchProjectImportRuntime
  importFile: typeof importProjectFileRuntime
  deleteProjects: typeof deleteProjectsRuntime
}

const RUNTIME: ProjectCreationRuntime = {
  create: createProjectWithImportRuntime,
  read: fetchProjectImportRuntime,
  importFile: importProjectFileRuntime,
  deleteProjects: deleteProjectsRuntime,
}

const GONE_COPY = 'The project could not be created.'

function message(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback
}

/** The server's code on a refusal, for the wizard to word (contract §6). */
export function projectCreationErrorCode(error: unknown): string | null {
  return error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
    ? error.code
    : null
}

/**
 * The wizard's server half (R286, R292): one create, a read every second
 * while the STEP imports (one at a time, the next a second after an answer),
 * Replace file or Add later after a failed import, and Cancel, which deletes
 * the importing project. A project the wizard leaves behind while importing
 * is the server's to delete. Once the project has left Importing, `onReady`
 * is handed its answer and nothing here deletes it.
 */
export function useProjectCreation({
  onReady,
  pollIntervalMs = 1_000,
  runtime = RUNTIME,
}: {
  onReady: (project: ProjectImportProjection) => void
  pollIntervalMs?: number
  runtime?: ProjectCreationRuntime
}) {
  const [phase, setPhase] = useState<ProjectCreationPhase>({ kind: 'idle' })
  const [error, setError] = useState<string | null>(null)
  const [errorCode, setErrorCode] = useState<string | null>(null)
  const phaseRef = useRef(phase)
  const runtimeRef = useRef(runtime)
  const onReadyRef = useRef(onReady)
  const operation = useRef<{ key: string; id: string } | null>(null)
  // Bumped by Cancel, so an answer to a command Cancel overtook is dropped.
  const epoch = useRef(0)

  useEffect(() => { phaseRef.current = phase }, [phase])
  useEffect(() => { runtimeRef.current = runtime }, [runtime])
  useEffect(() => { onReadyRef.current = onReady }, [onReady])

  // The same request keeps its operation id, so a retry after an unknown
  // outcome is the same command, never a second project.
  const operationFor = (request: unknown) => {
    const key = JSON.stringify(request)
    if (operation.current?.key !== key) operation.current = { key, id: crypto.randomUUID() }
    return operation.current.id
  }

  const move = (next: ProjectCreationPhase) => {
    phaseRef.current = next
    setPhase(next)
  }

  const report = (cause: unknown, fallback: string | null) => {
    setError(cause === null ? fallback : message(cause, fallback ?? ''))
    setErrorCode(projectCreationErrorCode(cause))
  }

  const settle = useCallback((project: ProjectImportProjection) => {
    if (project.status !== 'creating') {
      // The wizard stays busy until the page has opened the project.
      move({ kind: 'ready', projectId: project.id })
      onReadyRef.current(project)
      return
    }
    const next: ProjectCreationPhase = project.importState === 'failed'
      ? { kind: 'failed', projectId: project.id }
      : { kind: 'importing', projectId: project.id }
    const current = phaseRef.current
    if (current.kind === next.kind && 'projectId' in current && current.projectId === next.projectId) return
    move(next)
  }, [])

  const create = useCallback(async (input: ProjectCreationInput) => {
    report(null, null)
    move({ kind: 'creating' })
    try {
      settle(await runtimeRef.current.create({ ...input, operationId: operationFor(['create', input]) }))
    } catch (cause) {
      move({ kind: 'idle' })
      throw cause
    }
  }, [settle])

  /**
   * Replace file with a new draft file, or Add later with none; true once the
   * server took it.
   */
  const importFile = useCallback(async (initialFile: ProjectInitialFile | null) => {
    const current = phaseRef.current
    if (current.kind !== 'failed') return false
    const run = epoch.current
    report(null, null)
    move({ kind: 'sending', projectId: current.projectId })
    try {
      const project = await runtimeRef.current.importFile({
        projectId: current.projectId,
        initialFile,
        operationId: operationFor(['import', current.projectId, initialFile]),
      })
      if (epoch.current !== run) return false
      settle(project)
      return true
    } catch (cause) {
      if (epoch.current !== run) return false
      // The import ended meanwhile: where the project stands decides.
      if (projectCreationErrorCode(cause) === 'PROJECT_NOT_IMPORTING') {
        try {
          const project = await runtimeRef.current.read(current.projectId)
          if (epoch.current !== run) return false
          settle(project)
          return true
        } catch {
          // Reported below as the refusal it was.
        }
      }
      move(current)
      report(cause, 'The file could not be imported.')
      return false
    }
  }, [settle])

  /**
   * Deletes the project, also while a replace or an Add later is on its way
   * (R83); true once nothing is left.
   */
  const cancel = useCallback(async () => {
    const current = phaseRef.current
    if (current.kind !== 'importing' && current.kind !== 'failed' && current.kind !== 'sending') {
      return current.kind === 'idle'
    }
    epoch.current += 1
    report(null, null)
    move({ kind: 'sending', projectId: current.projectId })
    try {
      await runtimeRef.current.deleteProjects({
        projectIds: [current.projectId],
        operationId: operationFor(['cancel', current.projectId]),
      })
      move({ kind: 'idle' })
      return true
    } catch (cause) {
      // A send Cancel overtook has no answer left to wait for: the read decides.
      move(current.kind === 'sending' ? { kind: 'importing', projectId: current.projectId } : current)
      report(cause, 'The project could not be deleted.')
      return false
    }
  }, [])

  const importingId = phase.kind === 'importing' ? phase.projectId : null
  useEffect(() => {
    if (!importingId) return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const controller = new AbortController()
    const check = async () => {
      try {
        const project = await runtimeRef.current.read(importingId, controller.signal)
        if (!active) return
        settle(project)
      } catch (cause) {
        if (!active) return
        // A project that is gone ends the wait; anything else is read again.
        if (cause instanceof ProjectImportRuntimeError && cause.status === 404) {
          move({ kind: 'idle' })
          report(null, GONE_COPY)
          return
        }
      }
      if (active && phaseRef.current.kind === 'importing') {
        timer = setTimeout(() => { void check() }, pollIntervalMs)
      }
    }
    timer = setTimeout(() => { void check() }, pollIntervalMs)
    return () => {
      active = false
      controller.abort()
      if (timer) clearTimeout(timer)
    }
  }, [importingId, pollIntervalMs, settle])

  return { phase, error, errorCode, create, importFile, cancel }
}

export type ProjectCreation = ReturnType<typeof useProjectCreation>
