// The lab module on the test page (cards 4.8b, 4.8c; CC82 a): the app's own host (4.1a's LabViewerHost: one viewer per
// open viewer, its model load, theme, key scope, options and the ?labTest=1 handle), with the page's stand-ins laid
// over its services (lab-test-services.ts), the fixture's display link as its bundle read, and the app's side card
// content drawn into the module's side card slot (32.3, 2.8c) with the package's renderIssueList (2.9). With
// `?labTest=1` on a development build the page's own hook is published as window.labTestHost (the stand-ins, what the
// viewer said, a draft's Publish for the harness, 4.10b); the host publishes window.labApp, labViewer and THREE.
// Open-cad-view-before-index task 5.1: the page starts the open's timing tracker, as the app's 3D slot does, so the
// `kyumi.cad.open.*` marks exist here, and the hook carries the host's indexing state (`labTestHost.indexing`).

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { useTheme } from 'next-themes'
import {
  renderIssueList,
  type PinDraft,
  type PinView,
  type Severity,
  type Viewer,
  type ViewerEvents,
} from '@kyumi-ai/cad-engine'

import { LabViewerIndexingContext } from '@/components/workspace/lab-viewer/lab-viewer-context'
import type { LabViewerIndexing, LabViewerIndexingSnapshot } from '@/components/workspace/lab-viewer/lab-viewer-indexing'
import LabViewerHost from '@/components/workspace/lab-viewer/LabViewerHost'
import { startCadOpen } from '@/features/_shared'
import type { CadBundleRead } from '@/features/cad-bundle'
import { initialsFor } from '@/lib/author-utils'

import { publishLabTestHost } from './lab-test-gate'
import {
  createLabTestServices,
  pinFromDraft,
  type LabTestAnswers,
  type LabTestIssues,
  type LabTestSession,
} from './lab-test-services'

/** The lab's own empty line (comments-panel.js LIST_EMPTY), when the file has no issues at all (39 P5A). */
const LAB_LIST_EMPTY = 'No issues yet. Press C to place a pin.'
/** The side card's head (40.7A). */
const ISSUES_HEAD = 'Issues'
const VIEWER_EVENT_NAMES = ['model', 'mode', 'dirty', 'pindraft', 'pinopen', 'pinclose', 'sidecard', 'notice'] as const
const EVENT_LOG_LIMIT = 500

export interface LabTestEventRecord {
  name: string
  detail: unknown
  at: number
}

/** window.labTestHost: the harness's way to the stand-ins (4.10b). */
export interface LabTestHost {
  viewer: Viewer
  /** The file on show's stand-ins (the page keeps them per fixture across Close and reopen). */
  readonly issues: LabTestIssues
  readonly answers: LabTestAnswers
  events: LabTestEventRecord[]
  /** The lab's mode word, from the `mode` event (the header's status spot is 4.1b's). */
  readonly mode: string | null
  readonly draft: PinDraft | null
  /**
   * The viewer's indexing state as the screen around it reads it (the host's store, open-cad-view-before-index): the
   * phase (`none`, `indexing`, `finishing`, `failed`) and the read's numbers; null before the viewer is made.
   */
  readonly indexing: LabViewerIndexingSnapshot | null
  /**
   * The host's pin form (39 P1A) stands in here: Publish for the draft the last placing click made. `raiser`, a name: the
   * person who raises it, standing in for another signed-in person (the app's raiser is the signed-in person, 31.5B; the
   * harness's IT1 raises as two people); the page's own person otherwise. No `title` keeps the draft's prefilled one (GD&T's
   * Raise issue, 2.31), as the form's Publish does when the title is left as it came.
   */
  publishDraft(fields: { title?: string; severity?: Severity; kind?: string; raiser?: string }): PinView
  cancelDraft(): void
}

function pinsChanged(previous: Map<string, PinView>, next: readonly PinView[]) {
  const nextIds = new Set(next.map((pin) => pin.issueId))
  return {
    removed: [...previous.keys()].filter((id) => !nextIds.has(id)),
    changed: next.filter((pin) => previous.get(pin.issueId) !== pin),
  }
}

export function LabTestViewerHost({ fileVersionId, fileName, readBundle, session, labTest, labGeometry = false }: {
  fileVersionId: string
  fileName: string
  readBundle: (fileVersionId: string, signal?: AbortSignal) => Promise<CadBundleRead>
  /** The fixture's stand-ins, held by the page: they outlive a Close and never follow another fixture. */
  session: LabTestSession
  labTest: boolean
  /** The lab's own measuring service at /api (`?geometry=lab`), read once per mount; none otherwise. */
  labGeometry?: boolean
}) {
  const [viewer, setViewer] = useState<Viewer | null>(null)
  const [mode, setMode] = useState<string | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  // The file on show's stand-ins and what the module holds of its pins, read by the services and handlers.
  const sessionRef = useRef(session)
  const pushedRef = useRef(new Map<string, PinView>())
  const pushChangesRef = useRef<() => void>(() => {})
  const eventsRef = useRef<LabTestEventRecord[]>([])
  const [record] = useState(() => (name: string, detail: unknown) => {
    const events = eventsRef.current
    events.push({ name, detail, at: Date.now() })
    if (events.length > EVENT_LOG_LIMIT) events.splice(0, events.length - EVENT_LOG_LIMIT)
  })
  // The host's indexing store, heard as the app's screen hears it (the context), for the harness's hook.
  const indexingRef = useRef<LabViewerIndexing | null>(null)
  const [hearIndexing] = useState(() => (indexing: LabViewerIndexing | null) => { indexingRef.current = indexing })
  // The open's first timing mark, which the app's 3D slot records (the page mounts the host without it): a new read is
  // a new open. The marks stay on the page's User Timing; no summary is sent from here.
  useLayoutEffect(() => {
    startCadOpen({ fileVersionId, path: 'reopen' })
  }, [fileVersionId, readBundle])
  useEffect(() => {
    if (sessionRef.current === session) return
    // Another fixture in the same viewer: its pins go after its model's ready, none of the last file's follow.
    sessionRef.current = session
    pushedRef.current = new Map()
  }, [session])
  // The app's appearance (AppearanceProvider's next-themes), for the lab's setTheme.
  const { setTheme } = useTheme()
  const setThemeRef = useRef(setTheme)
  useEffect(() => { setThemeRef.current = setTheme }, [setTheme])
  // Read once per mount by the host, like its test flag.
  const [serviceOverrides] = useState(() => createLabTestServices({
    session: () => sessionRef.current,
    forget: (issueId) => { pushedRef.current.delete(issueId) },
    // The module's own save came back: its answer is what the module already holds, so it is not pushed again (D2 Versions).
    held: (pin) => { pushedRef.current.set(pin.issueId, pin) },
    record,
    chooseTheme: (theme) => setThemeRef.current(theme),
    labGeometry,
  }))

  useEffect(() => {
    if (!viewer) return
    const current = () => sessionRef.current
    const events: LabTestEventRecord[] = []
    eventsRef.current = events
    let currentMode: string | null = null
    let draft: PinDraft | null = null

    // What the module holds of the stand-in pins: every model starts from the lab's own store, so all of them go again
    // after each ready (2.20 review); between loads only what changed goes.
    const pushAll = () => {
      const { pinned } = current().issues.snapshot()
      // The file's GD&T too: the module keeps a host's GD&T in memory only (2.27), so each ready model gets them again.
      viewer.commands.annotations.replace(current().annotations.list())
      viewer.commands.pins.replace([...pinned])
      viewer.commands.pins.show(pinned.map((pin) => pin.issueId))
      pushedRef.current = new Map(pinned.map((pin) => [pin.issueId, pin]))
    }
    pushChangesRef.current = () => {
      const { pinned } = current().issues.snapshot()
      const { removed, changed } = pinsChanged(pushedRef.current, pinned)
      if (removed.length || changed.length) {
        for (const id of removed) viewer.commands.pins.remove(id)
        for (const pin of changed) viewer.commands.pins.upsert(pin)
        viewer.commands.pins.show(pinned.map((pin) => pin.issueId))
      }
      pushedRef.current = new Map(pinned.map((pin) => [pin.issueId, pin]))
    }
    // A pin the module drew itself (a committed draft) is marked as held before the store changes.
    const heldByViewer = (pin: PinView) => { pushedRef.current.set(pin.issueId, pin) }

    const offs = VIEWER_EVENT_NAMES.map((name) => viewer.on(name, (event: ViewerEvents[typeof name]) => {
      record(`event.${name}`, event)
    }))
    offs.push(viewer.on('model', (event) => { if (event.state === 'ready') pushAll() }))
    offs.push(viewer.on('mode', ({ word }) => {
      currentMode = word
      setMode(word)
    }))
    offs.push(viewer.on('pinopen', ({ issueId }) => setOpenId(issueId)))
    offs.push(viewer.on('pinclose', () => setOpenId(null)))
    offs.push(viewer.on('dirty', ({ kind }) => { if (kind !== 'pin-draft') draft = null }))
    offs.push(viewer.on('pindraft', ({ draft: next, issueId }) => {
      if (!issueId) {
        draft = next
        return
      }
      // The fold's Place Pin (39 R6A): the click places that issue's pin, with no form.
      const { issues } = current()
      const tile = issues.find(issueId)
      if (!tile) return
      const pin: PinView = {
        ...tile,
        position: next.position,
        normal: next.normal,
        anchor: next.anchor,
        headOffset3d: next.headOffset3d,
        savedCut: next.savedCut,
        cameraState: next.cameraState,
        version: String((Number(tile.version) || 0) + 1),
      }
      viewer.commands.pins.commitDraft(pin)
      heldByViewer(pin)
      issues.upsertPin(pin)
    }))

    const host: LabTestHost = {
      viewer,
      get issues() { return current().issues },
      get answers() { return current().answers },
      events,
      get mode() { return currentMode },
      get draft() { return draft },
      get indexing() { return indexingRef.current?.snapshot() ?? null },
      publishDraft(fields) {
        if (!draft) throw new Error('No pin draft to publish.')
        const { issues } = current()
        const user = serviceOverrides.host?.user?.() ?? { name: '', initials: '' }
        const raiser = fields.raiser?.trim()
          ? { name: fields.raiser.trim(), initials: initialsFor(fields.raiser.trim()) }
          : { name: user.name, initials: user.initials }
        const pin = pinFromDraft(draft, {
          issueId: issues.nextId(),
          title: fields.title ?? draft.title ?? '',
          kind: fields.kind ?? 'finding',
          severity: fields.severity ?? draft.severity ?? 'major',
          raiser,
          revision: 1,
        })
        draft = null
        viewer.commands.pins.commitDraft(pin)
        heldByViewer(pin)
        issues.upsertPin(pin)
        return pin
      },
      cancelDraft() {
        draft = null
        viewer.commands.pins.cancelDraft()
      },
    }
    const unpublishHost = labTest ? publishLabTestHost(host) : () => {}
    return () => {
      for (const off of offs) off()
      unpublishHost()
      pushChangesRef.current = () => {}
    }
  }, [labTest, record, serviceOverrides, viewer])

  // The file on show's store: a change the host makes (the harness, the list's trash) goes to the module.
  useEffect(() => session.issues.subscribe(() => pushChangesRef.current()), [session])

  return (
    <div className="relative flex min-h-0 min-w-0 flex-col" data-lab-mode={mode ?? ''} data-lab-test-host="">
      <LabViewerIndexingContext.Provider value={hearIndexing}>
        <LabViewerHost
          fileName={fileName}
          fileVersionId={fileVersionId}
          onViewer={(next) => {
            setViewer(next)
            if (!next) {
              setMode(null)
              setOpenId(null)
            }
          }}
          readBundle={readBundle}
          serviceOverrides={serviceOverrides}
        />
      </LabViewerIndexingContext.Provider>
      {viewer ? <LabTestIssuePanel openId={openId} record={record} session={session} viewer={viewer} /> : null}
    </div>
  )
}

/**
 * The app's content in the lab's side card (32.3, card 2.8c's slot): the stand-in issues drawn with the package's
 * renderIssueList (the tiles, the "Pinned on rev N" note and the "Not pinned" fold are the lab's own, 2.9), and the head
 * "Issues" with the bucket's count (40.7A, 39 X1A).
 */
function LabTestIssuePanel({ viewer, session, openId, record }: {
  viewer: Viewer
  session: LabTestSession
  openId: string | null
  record(name: string, detail: unknown): void
}) {
  const { issues, answers } = session
  const snapshot = useSyncExternalStore(issues.subscribe, issues.snapshot)
  const [foldOpen, setFoldOpen] = useState(false)
  // The viewer's pinmarks: row 3 changed ("Hidden by cut", "Part hidden", "Pin hidden", the re-find note), so draw again.
  const [marks, setMarks] = useState(0)
  useEffect(() => viewer.on('pinmarks', () => setMarks((n) => n + 1)), [viewer])
  const boxRef = useRef<HTMLDivElement>(null)
  const total = snapshot.pinned.length + snapshot.unpinned.length

  useEffect(() => {
    const box = boxRef.current
    if (!box) return
    return renderIssueList(box, {
      bucket: 'open',
      pinned: [...snapshot.pinned],
      olderRevision: [],
      unpinned: [...snapshot.unpinned],
      foldOpen,
      // PK13 A (the fold alone) when only unpinned issues are left; the lab's line when there are none.
      emptyText: total ? '' : LAB_LIST_EMPTY,
      openId,
    }, {
      open: (issueId) => {
        if (snapshot.pinned.some((pin) => pin.issueId === issueId)) viewer.commands.pins.open(issueId)
      },
      // The app's confirm, then delete (R4-3A): the same answer the viewer's own delete gets. The host says it, so
      // the store's change goes to the module as a quiet removal.
      delete: (issueId) => {
        record('list.delete', { issueId, answer: answers.delete })
        if (answers.delete) issues.remove(issueId)
      },
      placePin: (issueId) => viewer.commands.pins.startPlace({ issueId }),
      openRevision: () => {},
      toggleFold: setFoldOpen,
      // A pinned tile's row 3 as the viewer answers it (2.57), as the app's list does (card 5.16); null on a package
      // without the command, or when it throws.
      markOf: (issueId) => {
        try {
          const pins: Partial<Viewer['commands']['pins']> = viewer.commands.pins
          return typeof pins.markOf === 'function' ? pins.markOf(issueId) ?? null : null
        } catch {
          return null
        }
      },
    })
  }, [answers, foldOpen, issues, marks, openId, record, snapshot, total, viewer])

  useEffect(() => {
    // 0 when the file has none: the chip hides at 0, and a null keeps the rail's last count (D7: the lab keeps the last count
    // given while Back shows), so the last delete would leave "1" on the rail (4.10b round 4).
    viewer.commands.sideCard.setHead({ title: ISSUES_HEAD, count: total })
  }, [total, viewer])

  return createPortal(<div data-lab-test-issues="" ref={boxRef} />, viewer.slots.sideCardBody)
}
