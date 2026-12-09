import { useCallback, useEffect, useMemo, useRef } from 'react'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useLocation } from 'react-router-dom'
// App toasts go through the open viewer's lane first (5.8b, CC102).
import { appToast as toast } from '@/features/cad-viewer-toasts'
import {
  createSupabaseTransportAuthPort,
  displayProjectIdentity,
  runProjectEventStream,
  type DomainEventEnvelopeV1,
} from '@/features/_shared'
import { fetchVersionProjectFiles } from '@/features/version-tree'
import { useOptionalOrganization } from '@/features/org-context'
import { useAuth } from '@/hooks/use-auth'
import { useProjects } from '@/hooks/use-projects'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'
import { useDfmStore } from '@/stores/dfmStore'

interface TerminalEvent {
  fileVersionId: string
  status: 'ready' | 'failed'
  projectId: string | null
  projectName: string | null
  /** files.file_type - 'cad' is a 3D model, everything else is a 2D drawing. */
  fileType: string | null
  fileName: string | null
}

const DEBOUNCE_MS = 3000
const TERMINAL_STATUSES = new Set(['ready', 'failed'])
const PROJECT_UPDATED_EVENT = 'project.updated.v1'
// The same bound the stream's own `seenEvents` uses. A session that finishes a
// thousand jobs has long since shown every one of those toasts.
const MAX_SEEN_TERMINAL_JOBS = 1_000
// Hoisted so the `= []` default cannot mint a new array on every render while
// `useProjects` has no data — that identity feeds the subscription effect below,
// and a fresh one re-runs it. Cheap, and it removes a footgun rather than a
// measurable cost: mapping an empty list opens no streams to tear down.
const EMPTY_PROJECTS: never[] = []

/** Human label for a file's surface kind, used in the "ready" toast title. */
function kindLabel(fileType: string | null, plural = false): string {
  const noun = fileType === 'cad' ? '3D model' : '2D drawing'
  return plural ? `${noun}s` : noun
}

/** Build a type-specific "ready" title: "3D model ready", "2 2D drawings ready", or "3 files ready" when mixed. */
function readyTitle(readyEvents: TerminalEvent[]): string {
  if (readyEvents.length === 1) return `${kindLabel(readyEvents[0].fileType)} ready`
  const allCad = readyEvents.every((e) => e.fileType === 'cad')
  const noneCad = readyEvents.every((e) => e.fileType !== 'cad')
  if (allCad || noneCad) return `${readyEvents.length} ${kindLabel(readyEvents[0].fileType, true)} ready`
  return `${readyEvents.length} files ready`
}

// A processing event may only invalidate state that processing can change, and
// only for its own project/file version. The previous family-wide set (which
// also included the unrelated projects list) turned every job event into a
// full-page refetch burst plus artifact re-signing.
//
// `active-processing-jobs` is deliberately a prefix: it covers the
// project-scoped key and the app-wide `__all__` / `__all_by_project__` views,
// all of which exist to answer "is anything processing right now".
function invalidateProcessingState(
  queryClient: QueryClient,
  projectId: string,
  fileVersionId: string | null,
  refreshArtifacts: boolean,
): void {
  queryClient.invalidateQueries({ queryKey: ['active-processing-jobs'] })
  queryClient.invalidateQueries({ queryKey: ['project-artifact-status', projectId] })
  if (!refreshArtifacts) return
  queryClient.invalidateQueries({ queryKey: ['snapshot-file-artifact-availability'] })
  if (fileVersionId) {
    queryClient.invalidateQueries({ queryKey: ['processing-artifacts', fileVersionId] })
    queryClient.invalidateQueries({ queryKey: ['inflight-job', fileVersionId] })
    return
  }
  // No file version on the event (or reconciling after missed events): fall
  // back to the family prefixes rather than risk a stale artifact list.
  queryClient.invalidateQueries({ queryKey: ['processing-artifacts'] })
  queryClient.invalidateQueries({ queryKey: ['inflight-job'] })
}

// Heavier list/structure queries - only worth refetching when a job reaches a
// terminal state, because a newly-finished version/artifact can change which
// surface the workspace resolves (e.g. the 3D `stepVersionId` only appears once
// the file list includes the new version). Scoped to the event's project;
// `file-versions` is keyed by file id, which the event payload does not carry,
// so it stays a family prefix.
function invalidateTerminalState(queryClient: QueryClient, projectId: string): void {
  queryClient.invalidateQueries({ queryKey: ['files', projectId] })
  queryClient.invalidateQueries({ queryKey: ['file-versions'] })
}

// The Projects page orders by activity, so a finished job or a project edit
// moves rows. Invalidate, never reset: the list keeps its current rows (and the
// page keeps its selection) until the next fetch answers. The catalog's own
// 15-second interval stays as the floor under this.
function invalidateProjectListState(queryClient: QueryClient): void {
  queryClient.invalidateQueries({ queryKey: ['project-catalog'] })
  queryClient.invalidateQueries({ queryKey: ['project-view-catalog'] })
  queryClient.invalidateQueries({ queryKey: ['project-view-details'] })
}

interface FileContext {
  fileType: string | null
  fileName: string | null
}

async function resolveFileContext(
  projectId: string,
  fileVersionId: string,
): Promise<FileContext | null> {
  try {
    const files = await fetchVersionProjectFiles(projectId)
    const file = files.find((candidate) => (
      candidate.versions.some((version) => version.id === fileVersionId)
    ))
    if (!file) return null
    return {
      fileType: file.file_type ?? null,
      fileName: file.name ?? null,
    }
  } catch {
    return null
  }
}

interface SeenTerminalJobs {
  ids: Set<string>
  order: string[]
}

function rememberTerminalJob(seen: SeenTerminalJobs, jobId: string): void {
  seen.ids.add(jobId)
  seen.order.push(jobId)
  if (seen.order.length <= MAX_SEEN_TERMINAL_JOBS) return
  const removed = seen.order.shift()
  if (removed) seen.ids.delete(removed)
}

export function useProcessingJobsRealtime(enabled = true) {
  const { user } = useAuth()
  // The *id*, never the object. Supabase re-parses a fresh session out of
  // storage on every visibility-driven recovery and re-emits SIGNED_IN, so the
  // `user` object has a new identity each time the tab regains focus even
  // though nothing about the user changed. Depending on the object below tore
  // down and re-created every stream subscription on each tab-in; because the
  // six sibling freshness hooks all key on this same string, they kept the
  // shared stream alive, so the re-subscribe landed on the late-subscriber
  // replay and reconciled every processing family. The whole burst, from one
  // dependency.
  const userId = user?.id ?? null
  const organizationId = useOptionalOrganization()?.activeOrganizationId ?? null
  const { data: projects = EMPTY_PROJECTS } = useProjects(enabled)
  const queryClient = useQueryClient()
  const location = useLocation()
  const auth = useMemo(() => createSupabaseTransportAuthPort(), [])

  const pendingRef = useRef<Map<string, TerminalEvent[]>>(new Map())
  const timerRef = useRef<Map<string, number>>(new Map())
  const locationRef = useRef(location.pathname)
  const mountedRef = useRef(true)
  // Lives for the hook's life, NOT for the subscription's. The set used to be
  // cleared whenever the effect restarted - which a projects refetch does - so
  // a terminal event redelivered across a reconnect passed the dedup check a
  // second time and toasted twice for one finished job.
  const seenTerminalRef = useRef<SeenTerminalJobs>({ ids: new Set(), order: [] })
  // The list is a lookup for names and for "is this project on screen", not a
  // subscription input: the organisation stream does not care how many projects
  // there are, so a refetch of the list must not re-open it.
  const projectsRef = useRef(projects)

  useEffect(() => {
    projectsRef.current = projects
  }, [projects])

  useEffect(() => {
    locationRef.current = location.pathname
  }, [location.pathname])

  const flushBatch = useCallback(
    (projectId: string) => {
      if (!mountedRef.current) return
      const events = pendingRef.current.get(projectId)
      if (!events || events.length === 0) return
      pendingRef.current.delete(projectId)
      timerRef.current.delete(projectId)

      const projectName = events[0].projectName ?? null
      const readyEvents = events.filter((e) => e.status === 'ready')
      const readyCount = readyEvents.length
      const failedCount = events.filter((e) => e.status === 'failed').length
      const totalCount = readyCount + failedCount

      const onWorkspace = locationRef.current.startsWith(`/project/${projectId}`)

      if (failedCount === 0 && readyCount > 0) {
        if (!onWorkspace) {
          // Single file → name the file; batch → name the project. Never the bare word "Project".
          const description = readyCount === 1
            ? readyEvents[0].fileName ?? projectName ?? undefined
            : projectName ?? undefined
          toast.success(readyTitle(readyEvents), { description })
        }
      } else if (failedCount > 0 && readyCount > 0) {
        toast.warning(`${failedCount} of ${totalCount} files failed`, {
          description: projectName ? `${readyCount} ready · ${projectName}` : `${readyCount} ready`,
        })
      } else if (failedCount > 0 && readyCount === 0) {
        const msg = totalCount === 1
          ? 'File processing failed'
          : `Processing failed for all ${failedCount} files`
        toast.error(msg, { description: projectName ?? undefined })
      }
    },
    [],
  )

  const enqueueEvent = useCallback(
    (event: TerminalEvent) => {
      if (!mountedRef.current) return
      const key = event.projectId ?? '__unknown__'
      const bucket = pendingRef.current.get(key) ?? []
      bucket.push(event)
      pendingRef.current.set(key, bucket)

      const existing = timerRef.current.get(key)
      if (existing) window.clearTimeout(existing)
      timerRef.current.set(
        key,
        window.setTimeout(() => flushBatch(key), DEBOUNCE_MS),
      )
    },
    [flushBatch],
  )

  // Full per-project reconciliation, used when realtime may have missed events
  // for a project (first connect, gap, resync, access change).
  const reconcileProject = useCallback((projectId: string) => {
    invalidateProcessingState(queryClient, projectId, null, true)
    invalidateTerminalState(queryClient, projectId)
  }, [queryClient])

  // One stream now stands in for what used to be a stream per project, so a
  // missed window is a missed window for every project on screen.
  const reconcileVisibleProjects = useCallback(() => {
    for (const project of projectsRef.current) reconcileProject(project.id)
  }, [reconcileProject])

  useEffect(() => {
    if (!userId || !enabled || !organizationId) return
    mountedRef.current = true
    const controller = new AbortController()

    const handleEvent = async (event: DomainEventEnvelopeV1) => {
      // The event names its own project; the list only says whether that
      // project is one the page is showing.
      const projectId = event.project_id
      if (!projectId) return
      const listed = projectsRef.current.find((project) => project.id === projectId) ?? null

      if (event.event_type === PROJECT_UPDATED_EVENT) {
        if (listed) invalidateProjectListState(queryClient)
        return
      }
      if (!event.event_type.startsWith('processing.')) return
      const jobId = typeof event.payload.job_id === 'string' ? event.payload.job_id : null
      const fileVersionId = typeof event.payload.file_version_id === 'string'
        ? event.payload.file_version_id
        : null
      const status = typeof event.payload.status === 'string' ? event.payload.status : null

      const isTerminal = Boolean(status && TERMINAL_STATUSES.has(status))
      invalidateProcessingState(queryClient, projectId, fileVersionId, isTerminal)
      if (!status || !jobId || !fileVersionId || !isTerminal) return
      if (listed) invalidateProjectListState(queryClient)
      if (seenTerminalRef.current.ids.has(jobId)) return
      rememberTerminalJob(seenTerminalRef.current, jobId)

      invalidateTerminalState(queryClient, projectId)

      const store = useDfmStore.getState()
      if (status === 'ready') {
        if (store.drawingProcessing[fileVersionId]) store.clearDrawingProcessing(fileVersionId)
        if (store.stepProcessing[fileVersionId]) store.clearStepProcessing(fileVersionId)
      } else {
        if (store.drawingProcessing[fileVersionId]) {
          store.setDrawingProcessing(fileVersionId, {
            status: 'failed',
            errorCode: 'processing_failed',
            errorMessage: 'Processing failed.',
          })
        }
        if (store.stepProcessing[fileVersionId]) {
          store.setStepProcessing(fileVersionId, {
            status: 'failed',
            errorCode: 'processing_failed',
            errorMessage: 'Processing failed.',
          })
        }
      }

      if (!mountedRef.current) return
      // A project the list does not carry gets no name rather than a guessed
      // one; the notice still names the file.
      const projectIdentity = listed ? displayProjectIdentity(listed.name) : null
      const fileContext = await resolveFileContext(projectId, fileVersionId)
      if (!mountedRef.current) return
      enqueueEvent({
        fileVersionId,
        status: status as 'ready' | 'failed',
        projectId,
        projectName: projectIdentity,
        fileType: fileContext?.fileType ?? null,
        fileName: fileContext?.fileName ?? null,
      })
    }

    void runProjectEventStream({
      baseUrl: getBackendApiBaseUrl(),
      organizationId,
      userId,
      auth,
      signal: controller.signal,
      handlers: {
        onReady: async (_cursor, meta) => {
          if (!meta?.resumed) reconcileVisibleProjects()
        },
        onEvent: handleEvent,
        onGap: async () => reconcileVisibleProjects(),
        onResyncRequired: async () => reconcileVisibleProjects(),
        onAccessRevoked: async () => reconcileVisibleProjects(),
      },
    })

    const timerMap = timerRef.current
    const pendingMap = pendingRef.current

    return () => {
      mountedRef.current = false
      controller.abort()
      for (const timer of timerMap.values()) {
        window.clearTimeout(timer)
      }
      timerMap.clear()
      pendingMap.clear()
    }
  }, [
    auth,
    enabled,
    enqueueEvent,
    organizationId,
    queryClient,
    reconcileVisibleProjects,
    userId,
  ])
}
