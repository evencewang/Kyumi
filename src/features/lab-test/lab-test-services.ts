// The test page's stand-ins for the lab module (cards 4.8b, 4.8c; 23.1C, 25 R2A, CC82 a): local stand-ins for pins,
// issues and settings, no sign-in, no server, laid over the app's own host services (4.1a's LabViewerHost: its model
// load, theme, key scope, options and test flag) member by member.
//
// What stands in for what:
// - issues: an in-memory list per fixture, held by the page (createLabTestSession), which the side card draws with the
//   package's renderIssueList;
// - pins: in memory with a version per pin, checked as the server checks it (move, saveHead, saveDrawings, requestDelete);
//   the module keeps a host's pins in memory only (card 2.27);
// - settings: the lab's own record in this browser's storage (the lab default, as 4.1a leaves it until 4.2);
// - annotations: the file's GD&T per fixture, held by the page with its session (the server keeps them per file) and kept in
//   this tab's session storage, so a reload finds them as the app's server would (4.10b round 4); the page pushes them to
//   the module after each ready model (the module keeps a host's GD&T in memory only, card 2.27);
// - kept measurements: in memory;
// - geometry: none (Measure, Properties and cut faces are the real-server lane's, 25 R2A): health() fails as the lab's
//   own does when its service does not answer; with `?geometry=lab` the lab's own service at /api (4.10b);
// - the raiser: the lab's own "Raised as" (no one is signed in on the test page);
// - the discard question and the delete confirm: answers a test sets;
// - the theme: the app's (4.1a's documentTheme) plus the lab theme's own `choose`, so the lab's setTheme (the harness's
//   one theme hook, labApp.setTheme) sets the app's appearance as the lab page's Theme row sets the lab page's (4.10b).

import {
  withLabDefaults,
  type AnnotationView,
  type KeptMeasurements,
  type PartialViewerServices,
  type PinDraft,
  type PinView,
  type Severity,
  type Stale,
  type StrokeChange,
} from '@kyumi-ai/cad-engine'

import { documentTheme } from '@/components/workspace/lab-viewer/lab-viewer-services'

/** An issue with no pin on this file (the fold's tile). */
export type LabTestTile = Omit<PinView, 'position' | 'normal' | 'anchor'>

export interface LabTestIssuesSnapshot {
  pinned: readonly PinView[]
  unpinned: readonly LabTestTile[]
}

/** The stand-in issue store: the issues of the file on show, pinned and not. */
export interface LabTestIssues {
  snapshot(): LabTestIssuesSnapshot
  subscribe(listener: () => void): () => void
  replace(next: { pinned?: readonly PinView[]; unpinned?: readonly LabTestTile[] }): void
  upsertPin(pin: PinView): void
  remove(issueId: string): void
  find(issueId: string): PinView | LabTestTile | undefined
  nextId(): string
}

export function createLabTestIssues(): LabTestIssues {
  let state: LabTestIssuesSnapshot = { pinned: [], unpinned: [] }
  let counter = 0
  const listeners = new Set<() => void>()
  const set = (next: LabTestIssuesSnapshot) => {
    state = next
    for (const listener of [...listeners]) listener()
  }
  return {
    snapshot: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    replace(next) {
      set({ pinned: [...(next.pinned ?? state.pinned)], unpinned: [...(next.unpinned ?? state.unpinned)] })
    },
    upsertPin(pin) {
      const pinned = state.pinned.some((item) => item.issueId === pin.issueId)
        ? state.pinned.map((item) => item.issueId === pin.issueId ? pin : item)
        : [...state.pinned, pin]
      set({ pinned, unpinned: state.unpinned.filter((item) => item.issueId !== pin.issueId) })
    },
    remove(issueId) {
      set({
        pinned: state.pinned.filter((item) => item.issueId !== issueId),
        unpinned: state.unpinned.filter((item) => item.issueId !== issueId),
      })
    },
    find: (issueId) => state.pinned.find((item) => item.issueId === issueId)
      ?? state.unpinned.find((item) => item.issueId === issueId),
    // Never an id the store already holds: a page reload starts the counter again while the harness seeds the pins it had
    // (4.10b round 3: a new pin must not replace a seeded one).
    nextId() {
      let id = `lab-test-issue-${++counter}`
      while (state.pinned.some((item) => item.issueId === id) || state.unpinned.some((item) => item.issueId === id)) id = `lab-test-issue-${++counter}`
      return id
    },
  }
}

const nextVersion = (version: string | undefined) => String((Number(version) || 0) + 1)

/** Answers a test can set: the discard question, the delete confirm, and a move someone else made first. */
export interface LabTestAnswers {
  discard: boolean
  delete: boolean
  staleBy: string | null
}


/** The file's GD&T on the test page: kept per fixture in this tab's session storage (4.10b round 4). */
export interface LabTestAnnotations {
  list(): AnnotationView[]
  get(id: string): AnnotationView | undefined
  set(item: AnnotationView): void
  delete(id: string): void
}

export const LAB_TEST_ANNOTATIONS_KEY = 'kyumi:labTestAnnotations:'

export function createLabTestAnnotations(key: string | null = null): LabTestAnnotations {
  const storageKey = key === null ? null : `${LAB_TEST_ANNOTATIONS_KEY}${key}`
  const items = new Map<string, AnnotationView>()
  try {
    const raw = storageKey ? globalThis.sessionStorage?.getItem(storageKey) : null
    for (const item of raw ? JSON.parse(raw) as AnnotationView[] : []) items.set(item.id, item)
  } catch { /* unreadable: start empty */ }
  const keep = () => {
    try { if (storageKey) globalThis.sessionStorage?.setItem(storageKey, JSON.stringify([...items.values()])) } catch { /* memory only */ }
  }
  return {
    list: () => [...items.values()],
    get: (id) => items.get(id),
    set(item) { items.set(item.id, item); keep() },
    delete(id) { items.delete(id); keep() },
  }
}

/** One file's stand-ins, kept by the page across Close and reopen (the server's issues live per file). */
export interface LabTestSession {
  issues: LabTestIssues
  answers: LabTestAnswers
  annotations: LabTestAnnotations
}

/** `key`, the fixture: its GD&T survive a reload of the page (session storage); none keeps them in memory only. */
export function createLabTestSession(key: string | null = null): LabTestSession {
  return { issues: createLabTestIssues(), answers: { discard: true, delete: true, staleBy: null }, annotations: createLabTestAnnotations(key) }
}

function staleError(byName: string): Stale {
  return Object.assign(new Error(`${byName} moved this pin first.`), { byName })
}

export interface LabTestServicesInput {
  /** The file on show's stand-ins, read at each call (a fixture change swaps them under the same viewer). */
  session(): LabTestSession
  /** The module deletes this pin itself (its "Pin deleted" line): the page must not push the removal again. */
  forget(issueId: string): void
  /**
   * The module's own save came back (move, saveDrawings, saveHead): the page records the answer in its copy and never pushes
   * it back to the module (D2 "Versions": an answer upserted late can drop a stroke still queued or undo a newer move).
   * Called before the store changes (4.10b round 3).
   */
  held?(pin: PinView): void
  /** Every ask the module made of the stand-ins, for the harness. */
  record(name: string, detail: unknown): void
  /** Sets the app's appearance (next-themes); the page passes it. */
  chooseTheme?(theme: 'light' | 'dark'): void
  /**
   * `?geometry=lab` (4.10b): the lab's own measuring service at the page's /api, as the lab page has it (the harness
   * routes /api to a lab API, as it does for the lab page). Otherwise none: Measure, Properties and cut faces are the
   * real-server lane's (25 R2A).
   */
  labGeometry?: boolean
}

/** The lab's three choices on the app's two appearances: System reads the browser's colour scheme. */
export function appearanceFor(choice: string, prefersDark: boolean): 'light' | 'dark' {
  if (choice === 'dark' || choice === 'light') return choice
  return prefersDark ? 'dark' : 'light'
}

export function createLabTestServices({ session, forget, held = () => {}, record, chooseTheme, labGeometry = false }: LabTestServicesInput): PartialViewerServices {
  const measurements = new Map<string | null, KeptMeasurements>()
  const pinOf = (issueId: string): PinView => {
    const pin = session().issues.snapshot().pinned.find((item) => item.issueId === issueId)
    if (!pin) throw new Error(`No pin for ${issueId} on the test page.`)
    return pin
  }
  // The real service refuses a version that is not the pin's current one; a plain Error (no user-visible words), so
  // a module sending a wrong version fails here as it would on the app.
  const currentPin = (operation: string, issueId: string, expectedVersion: string): PinView => {
    const pin = pinOf(issueId)
    if (pin.version !== expectedVersion) {
      record(`${operation}.versionMismatch`, { issueId, expectedVersion, version: pin.version })
      throw new Error(`Pin ${issueId} is at version ${pin.version}, not ${expectedVersion}.`)
    }
    return pin
  }
  // The lab's own raiser ("Raised as", raiser.js) and settings record, made over the app's theme so the lab's never
  // paints <html>. The settings: the lab's own record in this browser's storage (CC82), brought explicitly, so the
  // host's settings read (4.2) is skipped here and nothing waits for a signed-in person.
  const labDefaults = withLabDefaults({ theme: documentTheme() })
  const labHost = labDefaults.host
  // The lab's createViewer calls `theme.choose` when its setTheme or Theme row picks (main.js applyTheme); a member the
  // contract's theme does not name, so it is added past the type.
  const theme = Object.assign(documentTheme(), {
    choose(choice: string) {
      record('theme.choose', { choice })
      chooseTheme?.(appearanceFor(choice, globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false))
    },
  })
  return {
    settings: labDefaults.settings,
    // view-cube-axes G2b: the lab's own Up and Front (in memory, editable), so no orientation is read or saved here.
    ...(labDefaults.orientation ? { orientation: labDefaults.orientation } : {}),
    theme,
    geometry: labGeometry ? labDefaults.geometry : {
      health: () => Promise.reject(new Error('Health unavailable')),
      measure: async () => ({ ok: false, code: 'unavailable', error: 'Health unavailable' }),
    },
    pins: {
      async move(issueId, spot, expectedVersion) {
        record('pins.move', { issueId, expectedVersion })
        const { issues, answers } = session()
        if (answers.staleBy) throw staleError(answers.staleBy)
        const pin: PinView = { ...currentPin('pins.move', issueId, expectedVersion), ...spot, version: nextVersion(expectedVersion) }
        held(pin)
        issues.upsertPin(pin)
        return pin
      },
      // A head dragged away from rest or put back (2.37): kept with the pin as the server keeps it, so the harness's reads of
      // the stored offset and a reload find it (4.10b round 3; the app's own service is 5.11's saveHead).
      async saveHead(issueId, headOffset3d, expectedVersion) {
        record('pins.saveHead', { issueId, expectedVersion })
        const pin: PinView = { ...currentPin('pins.saveHead', issueId, expectedVersion), headOffset3d, version: nextVersion(expectedVersion) }
        held(pin)
        session().issues.upsertPin(pin)
        return pin
      },
      async saveDrawings(issueId, change: StrokeChange, expectedVersion) {
        record('pins.saveDrawings', { issueId, expectedVersion })
        const current = currentPin('pins.saveDrawings', issueId, expectedVersion)
        const strokes = current.drawings?.strokes ?? []
        const next = 'add' in change
          ? [...strokes.filter((stroke) => stroke.id !== change.add.id), change.add]
          : strokes.filter((stroke) => stroke.id !== change.remove)
        const pin: PinView = { ...current, drawings: { v: 1, strokes: next }, version: nextVersion(expectedVersion) }
        held(pin)
        session().issues.upsertPin(pin)
        return pin
      },
      async requestDelete(issueId) {
        const { issues, answers } = session()
        record('pins.requestDelete', { issueId, answer: answers.delete })
        if (answers.delete) {
          // The module deletes the pin itself on this yes, with the lab's "Pin deleted: {title}." line and its
          // pindeleted event: forget it first, so the store's change pushes no quiet removal ahead of it.
          forget(issueId)
          issues.remove(issueId)
        }
        return answers.delete
      },
    },
    annotations: {
      async save(item, expectedVersion) {
        record('annotations.save', { id: item.id, expectedVersion })
        const { annotations } = session()
        const saved = { ...item, version: nextVersion(annotations.get(item.id)?.version) }
        annotations.set(saved)
        return saved
      },
      async remove(id) {
        record('annotations.remove', { id })
        session().annotations.delete(id)
      },
    },
    measurements: {
      load: async () => measurements.get(null) ?? { bundleId: null, items: [] },
      async save(list) { measurements.set(null, list) },
    },
    host: {
      user: () => labHost.user(),
      // Stand-in Issues stay in this development page's in-memory session.
      canCreateIssue: () => true,
      async askDiscard(kind) {
        const { answers } = session()
        record('host.askDiscard', { kind, answer: answers.discard })
        return answers.discard
      },
    },
  }
}

/** A new issue's pin from a placing click's draft and the form's fields (the host's form, 39 P1A). */
export function pinFromDraft(draft: PinDraft, fields: {
  issueId: string
  title: string
  kind: string
  severity: Severity
  raiser: { name: string; initials: string }
  revision: number
}): PinView {
  return {
    position: draft.position,
    normal: draft.normal,
    anchor: draft.anchor,
    headOffset3d: draft.headOffset3d,
    savedCut: draft.savedCut,
    cameraState: draft.cameraState,
    issueId: fields.issueId,
    version: '1',
    kind: fields.kind,
    severity: fields.severity,
    title: fields.title,
    raiser: fields.raiser,
    status: 'open',
    revision: fields.revision,
    canMove: true,
    createdAt: new Date().toISOString(),
  }
}
