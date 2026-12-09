// The lab test page (cards 4.8a, 4.8b, 4.8c; 23.1C, 22.4C, 25 R2A): development builds only, no sign-in, no server.
//
// The node's viewer screen with fixture data: the app's viewer takeover (its header, Close; its old issue panel off)
// around the app's own lab viewer host (4.1a, CC82 a), the lab side card with the app's content, and local stand-ins
// for pins, issues and settings kept at page level (LabTestViewerHost, lab-test-services.ts). `?fixture=<STEP stem>` picks the fixture, the Drone by default; a fixture that is not in the
// fixtures map fails in the viewer's own failed state, never quietly swaps (CC36). `?labTest=1` publishes the test
// handle (25 R1A, R2-5A). `?indexing=view|attach|reload|mismatch|failed` scripts the bundle read as a build whose view
// comes before its index (open-cad-view-before-index; lab-fixtures.ts).

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import type { CameraState } from '@kyumi-ai/cad-engine'

import { KyumiButton } from '@/components/ui/kyumi-actions'
import {
  MasterNodeTreeViewerTakeoverSurface,
  type MasterNodeTreeSnapshotCollaborationPort,
  type MasterNodeTreeSnapshotTarget,
} from '@/features/master-node-tree'

import { nextRevisionTrip, type RevisionStop } from '@/features/cad-viewer-pins'

import { labTestRequested } from './lab-test-gate'
import {
  DEFAULT_LAB_FIXTURE,
  LAB_FIXTURE_PARAM,
  LAB_GEOMETRY_PARAM,
  LAB_INDEXING_PARAM,
  LAB_LOAD_PARAM,
  LAB_SIDECAR_PARAM,
  chooseFixture,
  fetchLabFixtures,
  fixtureBundleRead,
  type LabFixtureChoice,
  type LabFixturesManifest,
} from './lab-fixtures'
import { LabTestAppPinsHost, type LabTestRevisionTrip } from './LabTestAppPinsHost'
import { LabTestViewerHost } from './LabTestViewerHost'
import {
  createLabTestPinsServer,
  LAB_TEST_ACTOR,
  LAB_TEST_PERSON,
  LAB_TEST_RELEASE,
  type LabTestPinsServer,
} from './lab-test-pins-server'
import { createLabTestSession, type LabTestSession } from './lab-test-services'

/** The test page's project and revision, as the header names them. */
export const LAB_TEST_PROJECT = 'Lab fixtures'
export const LAB_TEST_REVISION = 'Rev 1'
/**
 * `&revision=N` with `?pins=app` (cards 5.2b, 5.11b; opt-in): the page reads as revision N's file of a part, not as a
 * project file (4.12b's default). The stand-in part holds the fixture as that revision and, for N > 1, as revision
 * N - 1 under a file version of its own with pins of its own (pins board 3: Rev 3 and Rev 2). "Open rev N" goes to
 * `&revision=N-1` as a history entry of its own (PK17 A), which the router's state names (a reload keeps it).
 */
const LAB_TEST_REVISION_PARAM = 'revision'
const olderFileVersion = (home: string, revision: number) => `${home}-rev${revision}`
interface LabTestTripState extends LabTestRevisionTrip {
  homeRevision: number
  toRevision: number
  /** The camera rev M was left in (card 5.11c), as the viewer read it on the trip's arrival. */
  homeCamera?: CameraState | null
}

/**
 * The stand-in's Issues kept across a reload (card 5.11b): the harness writes the seed it gave the page under this
 * session key before it reloads, and the page's new stand-in starts from it, as a server would still hold them.
 */
export const LAB_TEST_PINS_SEED_KEY = 'kyumi:labTestPinsSeed'
function keptSeed(): Parameters<LabTestPinsServer['seed']>[0] | null {
  try {
    const raw = globalThis.sessionStorage?.getItem(LAB_TEST_PINS_SEED_KEY)
    return raw ? JSON.parse(raw) as Parameters<LabTestPinsServer['seed']>[0] : null
  } catch {
    return null
  }
}

function tripOf(state: unknown): LabTestTripState | null {
  const trip = state && typeof state === 'object' ? (state as { labTestRevisionTrip?: unknown }).labTestRevisionTrip : null
  if (!trip || typeof trip !== 'object') return null
  const { id, issueId, toFileVersionId, homeRevision, toRevision, issueNodeId, homeCamera } = trip as Partial<LabTestTripState>
  return typeof id === 'string' && typeof issueId === 'string' && typeof toFileVersionId === 'string'
    && typeof homeRevision === 'number' && typeof toRevision === 'number'
    ? {
        id, issueId, toFileVersionId, homeRevision, toRevision, issueNodeId: issueNodeId ?? null,
        homeCamera: homeCamera && typeof homeCamera === 'object' ? homeCamera : null,
      } : null
}

type ManifestState =
  | { status: 'loading' }
  | { status: 'read'; manifest: LabFixturesManifest | null }
  | { status: 'failed'; error: string }

const unavailable = () => Promise.reject(new Error('Issues are local stand-ins on the lab test page.'))

function targetFor(choice: LabFixtureChoice | null, name: string): MasterNodeTreeSnapshotTarget {
  const entry = choice?.status === 'ready' ? choice.entry : null
  return {
    partId: `lab-fixture-${name}`,
    nodeId: `lab-fixture-${name}`,
    revisionNumber: 1,
    checkinId: 'lab-test',
    fileId: `lab-fixture-${name}`,
    fileVersionId: entry?.bundleId || `lab-fixture-${name}`,
    fileName: entry?.file ?? name,
    fileType: 'cad',
    versionNumber: 1,
    mimeType: 'model/step',
    contentHash: entry?.bundleId ?? '',
    createdAt: new Date(0).toISOString(),
    fileDeletedAt: null,
    writeAccess: { allowed: true, reason: null },
    mode: '3d',
  }
}

export function LabTestPage() {
  const [params] = useSearchParams()
  const location = useLocation()
  const navigate = useNavigate()
  const labTest = labTestRequested(`?${params.toString()}`)
  const asked = params.get(LAB_FIXTURE_PARAM)
  // `?pins=app` (card 5.11): the app's own pin wiring over a stand-in of the pin routes, in place of the page's own
  // pin stand-ins (which the harness drives, CC110). Read once per page.
  const [appPins] = useState(() => params.get('pins') === 'app')
  // With `&revision=N` (card 5.2b; any positive number) that wiring reads the page's file as revision N's, with its
  // "On 2D" set; without it, as a project file. Read with the address: the revision trip moves it (card 5.11b).
  const asRevision = useMemo(() => {
    const revision = Number(params.get(LAB_TEST_REVISION_PARAM))
    return Number.isInteger(revision) && revision > 0 ? revision : null
  }, [params])
  // Card 5.11b: the revision on show under `?pins=app`, the trip this history entry is, and the part's newest revision
  // the stand-in holds (the trip's home when on a trip); null without `&revision`: a project file.
  const shownRevision = appPins ? asRevision : null
  const trip = useMemo(() => (shownRevision !== null ? tripOf(location.state) : null), [location.state, shownRevision])
  const homeRevision = trip?.homeRevision ?? shownRevision
  // The Issue the last trip carried stays open on its way back (the entry left names no trip).
  const [lastTrip, setLastTrip] = useState<LabTestTripState | null>(null)
  if (trip && trip.id !== lastTrip?.id) setLastTrip(trip)
  const [servers] = useState(() => new Map<string, LabTestPinsServer>())
  const loadKey = params.get(LAB_LOAD_PARAM)
  const labGeometry = params.get(LAB_GEOMETRY_PARAM) === 'lab'
  // `?sidecar=` (use-measured-pick-window task 5.2): the deviation sidecar the stand-in read links.
  const sidecar = params.get(LAB_SIDECAR_PARAM)
  // `?indexing=` (open-cad-view-before-index task 5.1): the stand-in read answers a build viewable before it is ready.
  const indexing = params.get(LAB_INDEXING_PARAM)
  const [manifestState, setManifestState] = useState<ManifestState>({ status: 'loading' })
  const [open, setOpen] = useState(true)
  // The stand-ins per fixture, for the page's life: a Close and reopen finds the same issues, another fixture its own
  // (the server keeps issues per file). One Map for the page's life (state, not a ref: it is read while rendering).
  const [sessions] = useState(() => new Map<string, LabTestSession>())

  useEffect(() => {
    const controller = new AbortController()
    fetchLabFixtures(controller.signal).then(
      (manifest) => setManifestState({ status: 'read', manifest }),
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setManifestState({ status: 'failed', error: error instanceof Error ? error.message : String(error) })
        }
      },
    )
    return () => controller.abort()
  }, [])

  const choice = useMemo<LabFixtureChoice | null>(() => {
    if (manifestState.status === 'loading') return null
    if (manifestState.status === 'failed') {
      return { status: 'missing', name: asked?.trim() || DEFAULT_LAB_FIXTURE, reason: manifestState.error }
    }
    return chooseFixture(manifestState.manifest, asked)
  }, [asked, manifestState])
  // A new `load` value is a new read, so the host loads the same fixture again (its load effect follows the read).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const readBundle = useMemo(() => (choice ? fixtureBundleRead(choice, sidecar, indexing) : null), [choice, indexing, loadKey, sidecar])
  const name = choice?.name ?? (asked?.trim() || DEFAULT_LAB_FIXTURE)
  const homeTarget = useMemo(() => targetFor(choice, name), [choice, name])
  const target = useMemo(() => (shownRevision !== null && homeRevision !== null ? {
    ...homeTarget,
    revisionNumber: shownRevision,
    ...(shownRevision !== homeRevision
      ? { fileVersionId: olderFileVersion(homeTarget.fileVersionId, shownRevision) } : {}),
  } : homeTarget), [homeRevision, homeTarget, shownRevision])
  const session = useMemo(() => {
    let found = sessions.get(name)
    if (!found) {
      // Its GD&T survive a reload of the page, as the server keeps them (4.10b round 4).
      found = createLabTestSession(name)
      sessions.set(name, found)
    }
    return found
  }, [name, sessions])
  const server = useMemo(() => {
    const home = homeTarget.fileVersionId
    // A project file's routes and a part revision's are separate stand-ins.
    const key = `${home}|${homeRevision ?? 'file'}`
    let found = servers.get(key)
    if (!found) {
      found = createLabTestPinsServer(home, new Map([[LAB_TEST_ACTOR, LAB_TEST_PERSON]]), homeRevision !== null ? {
        home: homeRevision,
        // The older revision's own node: its own Issues answer there, not with this revision's (R189).
        older: homeRevision > 1 ? {
          fileVersionId: olderFileVersion(home, homeRevision - 1), revision: homeRevision - 1,
          releaseNodeId: `${LAB_TEST_RELEASE}-rev${homeRevision - 1}`,
        } : null,
      } : undefined)
      // With `?labTest=1`, the Issues the harness left for a reload (a server keeps them; 5.11b's reload on rev N).
      const kept = labTest ? keptSeed() : null
      if (kept) found.seed(kept)
      servers.set(key, found)
    }
    return found
  }, [homeRevision, homeTarget.fileVersionId, labTest, servers])
  const close = useCallback(() => setOpen(false), [])
  // "Open rev N" (5.11b): a history entry of its own that names the trip; a trip from a trip replaces it.
  const openRevision = useCallback((input: { issueId: string } & RevisionStop) => {
    if (shownRevision === null) return
    const next = new URLSearchParams(params)
    next.set(LAB_TEST_REVISION_PARAM, String(input.revision))
    const { trip: step, replace } = nextRevisionTrip({
      id: crypto.randomUUID(), issueId: input.issueId, to: input,
      current: trip ? { ...trip, home: null } : null,
      here: { home: null, revision: shownRevision },
    })
    const state: { labTestRevisionTrip: LabTestTripState } = {
      labTestRevisionTrip: {
        id: step.id, issueId: step.issueId, toFileVersionId: step.toFileVersionId,
        homeRevision: step.homeRevision, toRevision: step.toRevision, issueNodeId: step.issueNodeId,
        // A trip from a trip keeps the first home's camera (5.11c).
        ...(trip?.homeCamera ? { homeCamera: trip.homeCamera } : {}),
      },
    }
    navigate({ search: `?${next.toString()}` }, { replace, state })
  }, [navigate, params, shownRevision, trip])
  const carriedIssueId = trip?.issueId ?? (lastTrip && shownRevision === lastTrip.homeRevision ? lastTrip.issueId : null)
  // Card 5.11c: rev M's model and the camera it was left in, kept in the trip's entry (a reload keeps it).
  const homeFileVersionId = homeTarget.fileVersionId
  const revisionTrip = useMemo(() => (trip ? {
    homeRevision: trip.homeRevision, issueId: trip.issueId, toFileVersionId: trip.toFileVersionId, arrival: trip.id,
    back: () => navigate(-1),
    homeFileVersionId,
    homeCamera: trip.homeCamera ?? null,
    keepHomeCamera: (camera: CameraState) => {
      const state: { labTestRevisionTrip: LabTestTripState } = { labTestRevisionTrip: { ...trip, homeCamera: camera } }
      navigate({ search: location.search }, { replace: true, state })
    },
  } : null), [homeFileVersionId, location.search, navigate, trip])

  const collaboration = useMemo<MasterNodeTreeSnapshotCollaborationPort>(() => ({
    issues: {
      canCreate: false,
      disabledReason: null,
      create: unavailable,
      readMessages: unavailable,
      reply: unavailable,
      archive: unavailable,
    },
    viewer: {
      lastMode: '3d',
      // The manifest read first; then the app's host (4.1a) with the fixture's bundle read and the page's stand-ins.
      render: () => (readBundle ? appPins ? (
        <LabTestAppPinsHost
          carriedIssueId={carriedIssueId}
          fileName={target.fileName}
          fileVersionId={target.fileVersionId}
          labGeometry={labGeometry}
          labTest={labTest}
          {...(shownRevision !== null ? { openRevision } : {})}
          readBundle={readBundle}
          revision={asRevision}
          server={server}
          trip={trip}
        />
      ) : (
        <LabTestViewerHost
          fileName={target.fileName}
          fileVersionId={target.fileVersionId}
          labGeometry={labGeometry}
          labTest={labTest}
          readBundle={readBundle}
          session={session}
        />
      ) : null),
    },
  }), [appPins, asRevision, carriedIssueId, labGeometry, labTest, openRevision, readBundle, server, session, shownRevision,
    target, trip])

  if (!open) {
    return (
      <div className="flex h-dvh items-center justify-center bg-background" data-lab-test-page="closed">
        <KyumiButton onClick={() => setOpen(true)} variant="ghost">Open the viewer again</KyumiButton>
      </div>
    )
  }

  return (
    <div className="flex h-dvh flex-col bg-background" data-lab-test-page="open">
      <MasterNodeTreeViewerTakeoverSurface
        collaboration={collaboration}
        onClose={close}
        partName={name}
        projectName={LAB_TEST_PROJECT}
        // The page's scope (4.12b): "Rev N" with `&revision=N`; under `?pins=app` without it a project file, whose
        // list counts versions, so "Version N"; the page's own pin stand-ins keep "Rev 1".
        revisionLabel={shownRevision !== null ? `Rev ${shownRevision}`
          : appPins ? `Version ${target.versionNumber}` : LAB_TEST_REVISION}
        revisionTrip={revisionTrip}
        target={target}
      />
    </div>
  )
}
