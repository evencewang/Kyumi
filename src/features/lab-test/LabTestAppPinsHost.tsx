// The lab test page with the app's own pin wiring (card 5.11, `?pins=app`): the app's host (4.1a) with its real pins
// service, 3D list and Place Pin draft controllers (`host-pins.ts`), over a stand-in of the pin and list routes
// (`lab-test-pins-server.ts`) instead of the page's own pin stand-ins, so the wiring runs in a browser on the real
// package with no sign-in and no server. The side card shows the lab's list as the node viewer draws it (without the
// app's tabs and Issue content, which need the Issue routes). With `?labTest=1` on a development build the page's hook
// is window.labTestHost: the server (seed, another person's writes), the pins, the confirm's answers, a draft's Publish.
// Card 5.11b: an opened Issue shows its title and the app's own pin line (`IssuePinFoot` over `lab-pin-line.ts`, as
// the node viewer's Issue draws it): "Pinned on this model" with Pin actions, "Pinned on rev N" with "Open rev N"
// (the revision trip to the stand-in's older model), or "No pin on this file" with Place Pin.
// Card 5.33 (test support): `?geometry=lab` gives it the lab's measuring service, as on the plain test page; the head's
// back arrow closes the lab's pin with the Issue, and the Issue follows the pin's closing; the discard questions are
// recorded (`host.askDiscard`) and the hook has `cancelDraft`, as on the plain test page.
// Card 5.35 (test support, CC204): the lab's setTheme reaches the app's appearance, as on the plain test page.

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { useTheme } from 'next-themes'
import type { IssueProjectionWire } from '@/features/_shared'
import type { Severity, Viewer, ViewerEvents } from '@kyumi-ai/cad-engine'

import LabViewerHost from '@/components/workspace/lab-viewer/LabViewerHost'
import type { HostPins } from '@/components/workspace/lab-viewer/host-pins'
import { LabViewerPinsContext, type LabViewerPinsPort } from '@/components/workspace/lab-viewer/lab-viewer-context'
import type { CadBundleRead } from '@/features/cad-bundle'
import type { RevisionStop } from '@/features/cad-viewer-pins'
import { IssuePinFoot, labPinFootPort, labPinLine, type IssuePinFootPort } from '@/features/master-node-tree'
import { ConfirmContext } from '@/hooks/use-confirm'

import { publishLabTestHost } from './lab-test-gate'
import { LAB_TEST_ACTOR, LAB_TEST_PART, LAB_TEST_RELEASE, type LabTestPinsServer } from './lab-test-pins-server'
import { createLabTestServices, createLabTestSession } from './lab-test-services'

const EVENTS = ['model', 'mode', 'dirty', 'pindraft', 'pinopen', 'pinclose', 'sidecard', 'notice', 'filters', 'pinmarks'] as const

/** The confirm's answers (the delete question, the discard questions), set by the harness. */
export interface LabTestConfirmAnswers {
  delete: boolean
  discard: boolean
  asked: string[]
}

export interface LabTestAppPinsHandle {
  viewer: Viewer
  pins: HostPins
  server: LabTestPinsServer
  answers: LabTestConfirmAnswers
  /** The viewer's events (`event.<name>`) and the host's discard questions (`host.askDiscard`, 5.33). */
  events: { name: string; detail: unknown; at: number }[]
  publishDraft(fields: { title: string; severity?: Severity; kind?: string }): IssueProjectionWire
  /** The New issue form's Cancel (the node viewer's `draft.cancel`): the draft goes (5.33). */
  cancelDraft(): void
}

/** The page's revision trip (card 5.11b): the Issue it carries and the model it shows and turns on. */
export interface LabTestRevisionTrip {
  id: string
  issueId: string
  toFileVersionId: string
  /** The carried Issue's own revision node (R189; 5.11b review fix 1). */
  issueNodeId: string | null
}

export function LabTestAppPinsHost({
  fileVersionId, fileName, readBundle, labTest, server, revision = null, trip = null, carriedIssueId = null, openRevision,
  labGeometry = false,
}: {
  fileVersionId: string
  fileName: string
  readBundle: (fileVersionId: string, signal?: AbortSignal) => Promise<CadBundleRead>
  labTest: boolean
  /** The lab's own measuring service at /api (`?geometry=lab`), as on the plain test page; read once per mount (5.33). */
  labGeometry?: boolean
  /**
   * `&revision=N` (card 5.2b): the page reads as revision N's file (the stand-in's part and revision), so its list
   * also reads the "On 2D" set; null (the default), as a project file (4.12b's "Pinned on version N").
   */
  revision?: number | null
  /** The fixture's routes, held by the page across Close and reopen. */
  server: LabTestPinsServer
  /** The revision trip on show, and the Issue a trip carries (open on both revisions). */
  trip?: LabTestRevisionTrip | null
  carriedIssueId?: string | null
  /** "Open rev N" from the opened Issue's pin line. */
  openRevision?: (input: { issueId: string } & RevisionStop) => void
}) {
  const [viewer, setViewer] = useState<Viewer | null>(null)
  const carriedNode = trip?.issueNodeId ?? null
  // The revision node of the model on show (a part's revision, `&revision=N`), or null for a project file.
  const older = server.revisions.older
  const shownNode = revision ? older?.fileVersionId === fileVersionId ? older.releaseNodeId : LAB_TEST_RELEASE : null
  const [pins, setPins] = useState<HostPins | null>(null)
  const pinsRef = useRef<HostPins | null>(null)
  const [answers] = useState<LabTestConfirmAnswers>(() => ({ delete: true, discard: true, asked: [] }))
  const serverRef = useRef(server)
  serverRef.current = server
  // The handle's events: the viewer's, and the host's discard questions (5.33), one list per published handle.
  const eventsRef = useRef<LabTestAppPinsHandle['events']>([])
  const [record] = useState(() => (name: string, detail: unknown) => {
    eventsRef.current.push({ name, detail, at: Date.now() })
  })
  // The app's appearance (AppearanceProvider's next-themes), for the lab's setTheme, as on the plain page (5.35).
  const { setTheme } = useTheme()
  const setThemeRef = useRef(setTheme)
  useEffect(() => { setThemeRef.current = setTheme }, [setTheme])
  // The page's settings, geometry, annotations and measurements stand-ins and its raiser; the pins and the discard
  // questions are the app's own here. `?geometry=lab`: the lab's measuring service, as on the plain page (5.33).
  const [serviceOverrides] = useState(() => {
    const unused = createLabTestSession()
    const own = createLabTestServices({
      session: () => unused, forget: () => {}, record: () => {}, labGeometry,
      chooseTheme: (theme) => setThemeRef.current(theme),
    })
    const { pins: _pins, host, ...rest } = own
    void _pins
    return {
      ...rest,
      host: {
        user: host!.user!,
        // The app's own questions (host-pins: the draft's, the spot move's, the GD&T bar's), each recorded with its
        // answer, as the plain page records its stand-in's (5.33).
        async askDiscard(kind: 'pin-draft' | 'move-spot' | 'gdt') {
          const answer = pinsRef.current ? await pinsRef.current.draft.askDiscard(kind) : false
          record('host.askDiscard', { kind, answer })
          return answer
        },
      },
    }
  })
  // A project file's model by default (4.12b); with `&revision=N` a part revision's (5.11b), each of the stand-in's
  // revisions its own file version. The pins and list as seen from the model shown.
  const port = useMemo<LabViewerPinsPort>(() => ({
    // The revision on show (`&revision=N`, 5.2b): a part's file, each of the stand-in's revisions its own file version
    // (5.11b); without it a project file (4.12b). The pins and list as seen from the model shown.
    scope: (shown) => {
      const { revisions } = serverRef.current
      const older = revisions.older?.fileVersionId === shown ? revisions.older : null
      const releaseNodeId = revision ? older?.releaseNodeId ?? LAB_TEST_RELEASE : null
      return {
        fileVersionId: shown, projectId: 'lab-test', organizationId: 'lab-test', actorId: LAB_TEST_ACTOR, canWrite: false,
        // The synthetic actor can create Issues without editing the fixture model.
        canCreateIssue: true,
        partId: revision ? LAB_TEST_PART : null, releaseNodeId, draftId: null,
        revisionNumber: older ? older.revision : revision ?? 1,
        // A trip's carried Issue belongs to another revision (R189): this model also reads it there (5.11b fix 1).
        ...(releaseNodeId && carriedNode && carriedNode !== releaseNodeId ? { issueReleaseNodeId: carriedNode } : {}),
      }
    },
    onPins: (next) => {
      pinsRef.current = next
      setPins(next)
    },
    // As the API answers (R189): an exact read gives its own revision node's Issues only.
    runtimes: {
      pins: (scope) => serverRef.current.runtimes.pins({
        on: scope.fileVersionId, releaseNodeId: scope.partId ? scope.releaseNodeId : null,
      }),
      list: (scope) => serverRef.current.runtimes.list({
        exact: Boolean(scope.partId && scope.releaseNodeId), on: scope.fileVersionId,
        releaseNodeId: scope.partId ? scope.releaseNodeId : null,
      }),
    },
  }), [carriedNode, revision])
  const confirm = useMemo(() => async (question: { title: string }) => {
    answers.asked.push(question.title)
    return question.title.startsWith('Delete') ? answers.delete : answers.discard
  }, [answers])
  // The New issue form's own discard question (C8), which the node viewer's form asks (`askDraftDiscard`): here the
  // page's confirm with the form's title, answered by `answers.discard` (5.33).
  const askDraftDiscard = useMemo(() => () => confirm({ title: DRAFT_DISCARD_TITLE }), [confirm])

  useEffect(() => {
    if (!viewer || !pins) return
    const events: LabTestAppPinsHandle['events'] = []
    eventsRef.current = events
    const offs = EVENTS.map((name) => viewer.on(name, (detail: ViewerEvents[typeof name]) => {
      record(`event.${name}`, detail)
    }))
    const handle: LabTestAppPinsHandle = {
      viewer, pins, answers, events,
      get server() { return serverRef.current },
      publishDraft({ title, severity, kind }) {
        const session = pins.draft.session()
        if (!session?.geometry) throw new Error('No pin draft to publish.')
        const { fileVersionId: _file, ...spot } = session.geometry
        void _file
        const issue = serverRef.current.publish({
          title, kind: kind ?? 'finding', severity: severity ?? session.draft.severity ?? 'major', spot,
        })
        pins.published(issue, session.id)
        return issue
      },
      // As the node viewer's form Cancel (`draft.cancel`); with no draft of the form's, the lab's own is taken away.
      cancelDraft() {
        const session = pins.draft.session()
        if (session) pins.draft.cancel(session.id)
        else viewer.commands.pins.cancelDraft()
      },
    }
    const unpublish = labTest ? publishLabTestHost(handle) : () => {}
    return () => {
      for (const off of offs) off()
      unpublish()
    }
  }, [answers, labTest, pins, record, viewer])

  return (
    <ConfirmContext.Provider value={confirm as never}>
      <LabViewerPinsContext.Provider value={port}>
        <div className="relative flex min-h-0 min-w-0 flex-col" data-lab-app-pins="" data-lab-test-host="">
          <LabViewerHost
            fileName={fileName}
            fileVersionId={fileVersionId}
            onViewer={setViewer}
            readBundle={readBundle}
            serviceOverrides={serviceOverrides}
          />
          {viewer && pins ? <LabTestAppPinsPanel askDraftDiscard={askDraftDiscard} carriedIssueId={carriedIssueId}
            openRevision={openRevision} pins={pins} releaseNodeId={shownNode} trip={trip} viewer={viewer} /> : null}
        </div>
      </LabViewerPinsContext.Provider>
    </ConfirmContext.Provider>
  )
}

/** The New issue form's discard question (SideCardComposeTakeover's guard title). */
export const DRAFT_DISCARD_TITLE = 'Discard this issue?'

/**
 * The head's back arrow (5.33): the lab's own back (`#side-card-back` with no host back), so the lab's pin closes as its
 * back closes it (an annotate session ends as Done, a spot move is cancelled); `pinclose` then closes the Issue.
 */
function labBack(viewer: Viewer) {
  const button = viewer.slots.sideCardBody.closest('#side-card')?.querySelector<HTMLElement>('#side-card-back')
  if (!button) return
  // The host head without its back for this press only; the panel's effect gives the head its next face.
  viewer.commands.sideCard.setHead({ title: 'Issues', count: null })
  button.dispatchEvent(new MouseEvent('click', { bubbles: false, cancelable: true }))
}

/** The pin line's port with no app controller around it: nothing to remove, no app Place Pin of its own. */
const BARE_FOOT: IssuePinFootPort = {
  pinned: false,
  removal: { phase: 'idle', refusal: null },
  actionDisabledReason: null,
  repinDisabledReason: null,
  cancelRemove: () => {},
  confirmRemove: async () => null,
  retryRemove: async () => null,
  repin: () => {},
}

/**
 * The lab's list in the side card, with the head's chip at the bucket's count (40.7A, 39 X1A), as on the node viewer;
 * a tile or a pin head opens its Issue: "‹ Issues" in the head, the title, and the pin line at the foot (5.11b).
 */
function LabTestAppPinsPanel({ viewer, pins, trip, carriedIssueId, openRevision, releaseNodeId, askDraftDiscard }: {
  viewer: Viewer
  pins: HostPins
  /** The New issue form's discard question, the page's confirm (5.33). */
  askDraftDiscard: () => Promise<boolean>
  /** The revision node of the model on show, or null for a project file. */
  releaseNodeId: string | null
  trip: LabTestRevisionTrip | null
  carriedIssueId: string | null
  openRevision?: (input: { issueId: string } & RevisionStop) => void
}) {
  const snapshot = useSyncExternalStore(pins.subscribe, pins.snapshot)
  const [slot, setSlot] = useState<HTMLDivElement | null>(null)
  const [opened, setOpened] = useState<string | null>(carriedIssueId)
  const [titles] = useState(() => new Map<string, string>())
  const [removed, setRemoved] = useState<ReadonlySet<string>>(() => new Set())
  // The Issue a trip carries opens on both revisions (a reload on rev N finds it again).
  const [carried, setCarried] = useState(carriedIssueId)
  if (carriedIssueId !== carried) {
    setCarried(carriedIssueId)
    if (carriedIssueId) setOpened(carriedIssueId)
  }
  // The pin open in the lab, from its pinopen and pinclose: the Issue it opened closes with it (5.33).
  const openPin = useRef<string | null>(null)
  useEffect(() => {
    pins.setHandlers({
      onOpenIssue: (issue, _set, issueId) => {
        if (issue) titles.set(issueId, issue.title)
        setOpened(issueId)
      },
      askDraftDiscard,
      onIssueDeleted: (issueId) => setOpened((current) => (current === issueId ? null : current)),
      onPinRemoved: (issueId) => setRemoved((current) => new Set(current).add(issueId)),
      onPinPlaced: (issueId) => setRemoved((current) => {
        if (!current.has(issueId)) return current
        const next = new Set(current)
        next.delete(issueId)
        return next
      }),
    })
    // A model on its way in closes the open pin (a revision trip, a new load): the Issue stays, as the carried one does.
    let loading = false
    const offs = [
      viewer.on('model', ({ state }) => { loading = state === 'loading' }),
      viewer.on('pinopen', ({ issueId }) => {
        openPin.current = issueId
        const title = pins.pinOf(issueId)?.title
        if (title) titles.set(issueId, title)
        setOpened(issueId)
      }),
      // The lab closed the pin (Escape, a click on the model, its back): its Issue goes back to the list, as the lab's own
      // card goes back with it; an Issue opened from a tile with no pin here stays.
      viewer.on('pinclose', () => {
        const was = openPin.current
        openPin.current = null
        if (!loading && was) setOpened((current) => (current === was ? null : current))
      }),
    ]
    return () => { for (const off of offs) off() }
  }, [askDraftDiscard, pins, titles, viewer])
  // The model turns to the carried Issue's pin once rev N shows it, once per trip; the way back turns nothing (PK9 A).
  const arrival = trip ? JSON.stringify([trip.id, trip.issueId, trip.toFileVersionId]) : null
  useEffect(() => {
    const [, issueId, fileVersionId] = arrival ? JSON.parse(arrival) as [string, string, string] : []
    pins.turnOnArrival(issueId && fileVersionId ? { issueId, fileVersionId } : null)
  }, [arrival, pins])
  useEffect(() => {
    if (!slot) return
    pins.mountList(slot)
    return () => pins.mountList(null)
  }, [pins, slot])
  const count = snapshot.list?.headCount ?? null
  useEffect(() => {
    viewer.commands.sideCard.setHead(opened
      ? {
          title: 'Issues',
          count: null,
          // Back through the list, as the node viewer's head: the Issue closes, and with it the lab's pin (5.33).
          back: () => {
            if (openPin.current === opened) labBack(viewer)
            setOpened(null)
          },
        }
      : { title: 'Issues', count })
  }, [count, opened, viewer])
  // Keyed, so the list's element is never reused for the Issue (the list's teardown clears its element; 5.33).
  if (!opened) return createPortal(<div data-lab-test-issues="" key="list" ref={setSlot} />, viewer.slots.sideCardBody)
  const issue = pins.issueOf(opened)
  const title = issue?.title ?? pins.pinOf(opened)?.title ?? titles.get(opened) ?? ''
  const open = !issue || issue.status === 'open' || issue.status === 'in_progress'
  const port = labPinFootPort(BARE_FOOT, labPinLine({
    host: pins,
    issueId: opened,
    list: snapshot.list,
    listFileVersionId: snapshot.fileVersionId,
    shownFileVersionId: snapshot.shownFileVersionId,
    removedHere: removed.has(opened),
  }), {
    host: pins,
    issueId: opened,
    // The app's words for a closed Issue's pin (use-viewer-pin-mutations).
    placeDisabledReason: open ? null : 'Reopen this issue before changing its pin.',
    // An Issue of another revision takes no pin on this model (the API's 422; PK21 A, 5.11b review fix 1).
    placeOffered: !(issue?.release_node_id && releaseNodeId && issue.release_node_id !== releaseNodeId),
    ...(openRevision ? { openRevision: (stop: RevisionStop) => openRevision({ issueId: opened, ...stop }) } : {}),
  })
  return createPortal(
    <div className="mnt-viewer-issue-list" data-lab-test-issue={opened} key="issue" style={{ padding: 0 }}>
      <section aria-label="Selected issue" className="mnt-viewer-issue-list__detail" style={{ flex: 1, minHeight: 0 }}>
        <div style={{ flex: 1, minHeight: 0, padding: 'var(--k-space-16)' }}>
          <div className="mnt-viewer-issue-list__title-line"><h3>{title}</h3></div>
        </div>
        <div className="mnt-viewer-issue-list__detail-foot">
          <IssuePinFoot port={port} wording={{ pinnedOn: 'Pinned on this model', noPin: 'No pin on this file' }} />
        </div>
      </section>
    </div>,
    viewer.slots.sideCardBody,
  )
}
