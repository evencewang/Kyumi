import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  useLocation,
  useNavigate,
  useSearchParams,
} from 'react-router-dom'

import { workspaceDeepLinkHeld } from '@/lib/workspace-deep-link'

import {
  parseWorkspaceLocation,
  serializeWorkspaceLocation,
  workspaceLocationKey,
  workspaceLocationLevel,
  workspaceLocationParent,
  workspaceTransitionDirection,
} from './lib/location'
import type {
  WorkspaceLocation,
  WorkspaceLocationIssue,
  PendingWorkspaceCommentTarget,
  WorkspaceRevisionTrip,
  WorkspaceTransitionDirection,
  WorkspaceViewerCamera,
} from './types'

interface WorkspaceGraphViewport {
  x: number
  y: number
  zoom: number
}

interface WorkspaceHistoryState {
  workspaceParentKey?: string
  /** Exact URL search of the entry Back would pop to. Older entries only
   * carry `workspaceParentKey` and retain their legacy key-only behavior.
   * `null` means occurrence context entered during a replacement, after the
   * older entry had no exact witness, so a history pop is not safe. */
  workspaceParentSearch?: string | null
  /** Distinguishes a deliberate in-app definition-card selection from the
   * legacy `?selected=<partId>` compatibility URL. History state survives
   * conditional surface remounts and same-tab reloads without changing the
   * established URL grammar. */
  workspaceDefinitionSelectionPartId?: string
  workspaceIssue?: WorkspaceLocationIssue
  /** The viewer's revision trip this entry is (PK17 A), kept through a reload. */
  workspaceRevisionTrip?: WorkspaceRevisionTrip
}

interface WorkspaceUnavailableLocation {
  projectId: string
  locationKey: string
  parent: WorkspaceLocation | null
  message: string
}

interface UseWorkspaceNavigationOptions {
  projectId: string
  confirmNavigation?: (next: WorkspaceLocation) => boolean | Promise<boolean>
}

interface WorkspaceTransitionOptions {
  replace?: boolean
  /** The active surface already ran the registered draft guard. */
  skipConfirmation?: boolean
  /** The viewer's revision trip the new entry is (PK17 A): read back as `revisionTrip` while it is the current entry. */
  revisionTrip?: WorkspaceRevisionTrip
}

function historyState(value: unknown): WorkspaceHistoryState {
  return value && typeof value === 'object' ? value as WorkspaceHistoryState : {}
}

function text(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
function point(value: unknown): WorkspaceViewerCamera['position'] | null {
  if (!value || typeof value !== 'object') return null
  const { x, y, z } = value as Record<string, unknown>
  return finite(x) && finite(y) && finite(z) ? { x, y, z } : null
}

/**
 * A camera as an entry's state holds it (card 5.11c), copied to a plain object, or null when it is not one. The viewer
 * judges whether it is usable (2.56: an unusable camera opens in the new-model camera); this only keeps the shape.
 */
function readViewerCamera(value: unknown): WorkspaceViewerCamera | null {
  if (!value || typeof value !== 'object') return null
  const camera = value as Record<string, unknown>
  const position = point(camera.position)
  const target = point(camera.target)
  if (!position || !target) return null
  const projection = camera.projection === 'orthographic' || camera.projection === 'perspective' ? camera.projection : null
  return { position, target, up: point(camera.up), zoom: finite(camera.zoom) ? camera.zoom : null, projection }
}

/** A trip as an entry's state holds it, or null for anything else (an older entry, a hand-made state). */
function readRevisionTrip(value: unknown): WorkspaceRevisionTrip | null {
  if (!value || typeof value !== 'object') return null
  const trip = value as Partial<WorkspaceRevisionTrip>
  const home = trip.home as Partial<Extract<WorkspaceLocation, { kind: 'file' }>> | undefined
  if (!text(trip.id) || !text(trip.issueId) || !text(trip.toFileVersionId)
    || typeof trip.homeRevision !== 'number' || typeof trip.toRevision !== 'number'
    || !home || home.kind !== 'file' || !text(home.partId) || !text(home.nodeId) || !text(home.checkinId)
    || !text(home.fileId) || !text(home.fileVersionId)) return null
  return {
    ...trip,
    issueNodeId: text(trip.issueNodeId) ? trip.issueNodeId : null,
    homeCamera: readViewerCamera(trip.homeCamera),
  } as WorkspaceRevisionTrip
}

function hasOccurrenceContext(location: WorkspaceLocation | null) {
  if (!location) return false
  if (location.kind === 'parts') return Boolean(location.selectedOccurrence)
  return 'occurrenceOrigin' in location && Boolean(location.occurrenceOrigin)
}

/**
 * Versions is definition-scoped, but its Product Tree return target is one
 * exact occurrence. Callers selecting a Node, snapshot, or file naturally
 * name only that definition-level destination, so the navigation boundary
 * keeps the origin while the Part identity stays the same. An explicit origin
 * always wins, and an origin can never cross into another Part definition.
 */
function retainSamePartOccurrenceOrigin(
  current: WorkspaceLocation,
  requested: WorkspaceLocation,
): WorkspaceLocation {
  if (!('partId' in requested) || requested.occurrenceOrigin) return requested

  const currentOrigin = current.kind === 'parts'
    ? current.selectedPartId === requested.partId
      ? current.selectedOccurrence
      : undefined
    : 'partId' in current && current.partId === requested.partId
      ? current.occurrenceOrigin
      : undefined

  return currentOrigin
    ? { ...requested, occurrenceOrigin: currentOrigin }
    : requested
}

function useWorkspaceNavigationMemory() {
  const scrollByLocation = useRef(new Map<string, number>())
  const viewportByPart = useRef(new Map<string, WorkspaceGraphViewport>())
  const focusByLocation = useRef(new Map<string, string>())
  const [pendingCommentTarget, setPendingCommentTarget] = useState<
    PendingWorkspaceCommentTarget | null
  >(null)

  return useMemo(() => ({
    rememberScroll(locationKey: string, scrollTop: number) {
      scrollByLocation.current.set(locationKey, scrollTop)
    },
    scrollFor(locationKey: string) {
      return scrollByLocation.current.get(locationKey) ?? 0
    },
    rememberGraphViewport(partId: string, viewport: WorkspaceGraphViewport) {
      viewportByPart.current.set(partId, viewport)
    },
    graphViewportFor(partId: string) {
      return viewportByPart.current.get(partId) ?? null
    },
    rememberFocusOrigin(locationKey: string, elementId: string) {
      focusByLocation.current.set(locationKey, elementId)
    },
    focusOriginFor(locationKey: string) {
      return focusByLocation.current.get(locationKey) ?? null
    },
    rememberPendingCommentTarget(target: PendingWorkspaceCommentTarget | null) {
      setPendingCommentTarget(target)
    },
    pendingCommentTarget() {
      return pendingCommentTarget
    },
  }), [pendingCommentTarget])
}

export function useWorkspaceNavigation({
  projectId,
  confirmNavigation,
}: UseWorkspaceNavigationOptions) {
  const [searchParams, setSearchParams] = useSearchParams()
  const routerLocation = useLocation()
  const navigate = useNavigate()
  const parsed = useMemo(
    () => parseWorkspaceLocation(searchParams),
    [searchParams],
  )
  const currentKey = workspaceLocationKey(parsed.location)
  const [direction, setDirection] = useState<WorkspaceTransitionDirection>(0)
  const [unavailableRecord, setUnavailableRecord] = useState<WorkspaceUnavailableLocation | null>(
    null,
  )
  const currentLocationRef = useRef(parsed.location)
  const navigationAttemptRef = useRef(0)
  const state = historyState(routerLocation.state)
  const currentHistoryStateRef = useRef(state)
  const definitionSelectionPartId = parsed.location.kind === 'parts'
    ? parsed.location.selectedPartId
      && !parsed.location.selectedOccurrence
      && state.workspaceDefinitionSelectionPartId === parsed.location.selectedPartId
      ? parsed.location.selectedPartId
      : null
    : 'partId' in parsed.location && !parsed.location.occurrenceOrigin
      ? parsed.location.partId
      : null
  const issue = parsed.issue ?? state.workspaceIssue ?? null
  const unavailable = unavailableRecord?.projectId === projectId
    && unavailableRecord.locationKey === currentKey
    ? unavailableRecord
    : null

  useEffect(() => {
    currentLocationRef.current = parsed.location
    currentHistoryStateRef.current = state
  }, [parsed.location, state])

  useEffect(() => {
    const trackBrowserTraversal = () => {
      navigationAttemptRef.current += 1
      const next = parseWorkspaceLocation(window.location.search).location
      setDirection(workspaceTransitionDirection(currentLocationRef.current, next))
      setUnavailableRecord(null)
      currentLocationRef.current = next
    }
    window.addEventListener('popstate', trackBrowserTraversal)
    return () => {
      navigationAttemptRef.current += 1
      window.removeEventListener('popstate', trackBrowserTraversal)
    }
  }, [])

  const projectIdRef = useRef(projectId)
  const resettingProjectRef = useRef(false)
  useEffect(() => {
    if (projectIdRef.current === projectId) return
    projectIdRef.current = projectId
    navigationAttemptRef.current += 1
    resettingProjectRef.current = true
    setSearchParams(new URLSearchParams(), { replace: true, state: {} })
  }, [projectId, setSearchParams])

  useEffect(() => {
    if (!parsed.issue || resettingProjectRef.current) return
    // The Queue's landing link is the reader's to take off the URL, and it
    // mounts after this effect (30-queue F4, R55). Once the reader has let it
    // go, or it was never readable, the URL is the workspace's again.
    if (workspaceDeepLinkHeld(searchParams)) return
    setSearchParams(serializeWorkspaceLocation(parsed.location), {
      replace: true,
      state: { ...state, workspaceIssue: parsed.issue },
    })
  }, [parsed.issue, parsed.location, searchParams, setSearchParams, state])

  useEffect(() => {
    if (resettingProjectRef.current && searchParams.toString() === '') {
      resettingProjectRef.current = false
    }
  }, [searchParams])

  const isAllowed = useCallback(async (next: WorkspaceLocation) => (
    confirmNavigation ? await confirmNavigation(next) : true
  ), [confirmNavigation])

  const open = useCallback(async (
    requested: WorkspaceLocation,
    options?: WorkspaceTransitionOptions,
  ) => {
    const next = retainSamePartOccurrenceOrigin(currentLocationRef.current, requested)
    const nextSearchParams = serializeWorkspaceLocation(next)
    if (serializeWorkspaceLocation(currentLocationRef.current).toString() === nextSearchParams.toString()) {
      return true
    }
    const attempt = ++navigationAttemptRef.current
    if (!options?.skipConfirmation && !await isAllowed(next)) return false
    if (attempt !== navigationAttemptRef.current) return false
    const origin = currentLocationRef.current
    if (serializeWorkspaceLocation(origin).toString() === nextSearchParams.toString()) return true
    const nextDirection = workspaceTransitionDirection(origin, next)
    const originKey = workspaceLocationKey(origin)
    const parent = workspaceLocationParent(next)
    const parentKey = parent ? workspaceLocationKey(parent) : undefined
    const replace = options?.replace ?? nextDirection === 0
    const existingParentKey = currentHistoryStateRef.current.workspaceParentKey
    const existingParentSearch = currentHistoryStateRef.current.workspaceParentSearch
    const workspaceDefinitionSelectionPartId = next.kind === 'parts'
      && next.selectedPartId
      && !next.selectedOccurrence
      ? next.selectedPartId
      : undefined
    const workspaceParentKey = !replace && parentKey === originKey
      ? parentKey
      : replace && parentKey === existingParentKey
        ? parentKey
        : undefined
    const exactOccurrenceParent = hasOccurrenceContext(origin)
      || hasOccurrenceContext(parent)
    const workspaceParentSearch = !replace && parentKey === originKey
      ? exactOccurrenceParent
        ? serializeWorkspaceLocation(origin).toString()
        : undefined
      : replace && parentKey === existingParentKey
        ? existingParentSearch !== undefined
          ? existingParentSearch
          : exactOccurrenceParent
            ? null
            : undefined
        : undefined
    setDirection(nextDirection)
    setUnavailableRecord(null)
    currentLocationRef.current = next
    const workspaceRevisionTrip = next.kind === 'file' ? options?.revisionTrip : undefined
    currentHistoryStateRef.current = {
      workspaceParentKey,
      workspaceParentSearch,
      workspaceDefinitionSelectionPartId,
      ...(workspaceRevisionTrip ? { workspaceRevisionTrip } : {}),
    }
    setSearchParams(nextSearchParams, {
      replace,
      state: {
        workspaceParentKey,
        workspaceParentSearch,
        workspaceDefinitionSelectionPartId,
        ...(workspaceRevisionTrip ? { workspaceRevisionTrip } : {}),
      } satisfies WorkspaceHistoryState,
    })
    return true
  }, [isAllowed, setSearchParams])

  const back = useCallback(async (options?: Pick<
    WorkspaceTransitionOptions,
    'skipConfirmation'
  >) => {
    const parent = workspaceLocationParent(parsed.location)
    if (!parent) return false
    const attempt = ++navigationAttemptRef.current
    if (!options?.skipConfirmation && !await isAllowed(parent)) return false
    if (attempt !== navigationAttemptRef.current) return false
    setDirection(-1)
    setUnavailableRecord(null)
    const state = historyState(routerLocation.state)
    const parentSearch = serializeWorkspaceLocation(parent)
    const parentSearchMatches = state.workspaceParentSearch === undefined
      // History entries written before the exact witness was introduced keep
      // their key-only Back behavior. Newly written entries can distinguish
      // two occurrence refinements of the same `parts` screen.
      || state.workspaceParentSearch === parentSearch.toString()
    if (state.workspaceParentKey === workspaceLocationKey(parent) && parentSearchMatches) {
      navigate(-1)
      return true
    }
    const workspaceDefinitionSelectionPartId = parent.kind === 'parts'
      && parent.selectedPartId
      && !parent.selectedOccurrence
      && definitionSelectionPartId === parent.selectedPartId
      ? parent.selectedPartId
      : undefined
    setSearchParams(parentSearch, {
      replace: true,
      state: { workspaceDefinitionSelectionPartId } satisfies WorkspaceHistoryState,
    })
    return true
  }, [
    definitionSelectionPartId,
    isAllowed,
    navigate,
    parsed.location,
    routerLocation.state,
    setSearchParams,
  ])

  const reportUnavailable = useCallback((message: string) => {
    setUnavailableRecord({
      projectId,
      locationKey: currentKey,
      parent: workspaceLocationParent(parsed.location),
      message,
    })
  }, [currentKey, parsed.location, projectId])

  const recoverUnavailable = useCallback(async () => {
    if (!unavailable?.parent) return false
    return open(unavailable.parent, { replace: true })
  }, [open, unavailable])

  const clearUnavailable = useCallback(() => {
    setUnavailableRecord(null)
  }, [])

  const memory = useWorkspaceNavigationMemory()
  // The viewer's revision trip, while its entry is the current one (Back leaves it; Forward and a reload find it).
  const revisionTrip = useMemo(
    () => (parsed.location.kind === 'file' ? readRevisionTrip(state.workspaceRevisionTrip) : null),
    [parsed.location.kind, state.workspaceRevisionTrip],
  )

  // Card 5.11c: the trip on show keeps what the viewer learnt about it (the camera left on rev M) in its own entry, so
  // Back and a reload on rev N find it. Only while that trip's entry is the current one; the address stays.
  const keepRevisionTrip = useCallback((next: WorkspaceRevisionTrip) => {
    const shown = parsed.location.kind === 'file' ? readRevisionTrip(state.workspaceRevisionTrip) : null
    if (!shown || shown.id !== next.id) return false
    const kept = { ...state, workspaceRevisionTrip: next } satisfies WorkspaceHistoryState
    currentHistoryStateRef.current = kept
    setSearchParams(searchParams, { replace: true, state: kept })
    return true
  }, [parsed.location.kind, searchParams, setSearchParams, state])

  return {
    definitionSelectionPartId,
    location: parsed.location,
    locationKey: currentKey,
    level: workspaceLocationLevel(parsed.location),
    direction,
    issue,
    unavailable,
    dismissIssue: () => setSearchParams(searchParams, {
      replace: true,
      state: { ...state, workspaceIssue: undefined },
    }),
    reportUnavailable,
    recoverUnavailable,
    clearUnavailable,
    open,
    back,
    memory,
    revisionTrip,
    keepRevisionTrip,
  }
}

export type WorkspaceNavigation = ReturnType<typeof useWorkspaceNavigation>
