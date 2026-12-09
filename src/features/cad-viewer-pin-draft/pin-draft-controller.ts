/**
 * Place Pin with the app's New issue form (card 5.3; D7 "Place Pin", 39 P1A, 31.9A, C8, 39 M2A, CC72). The lab keeps
 * its placing (snapping, cursor, placing line, the ghost head) and hands each placing click to the host (`pindraft`,
 * `options.ownPinForm = false`, card 2.8b). This controller is the host's side of that hand-off, with no React and no
 * route of its own:
 *
 * - a `pindraft` opens a session: the draft, the pin geometry the form publishes, About's file and target line, and the
 *   prefilled title GD&T's Raise issue carries (`draft.title`, card 2.31); the geometry keeps the callout that Raise
 *   issue came from (`pindraft.calloutId`, 2.46), so Publish links the pin to it (card 5.13). A second click while the form is open moves
 *   the same draft (the lab keeps what the form sent); a Raise issue starts a new one. A draft for an existing issue
 *   (`issueId`, the fold's Place Pin, 39 R6A) is card 5.2b's and is left alone here;
 * - the form's live title and severity go to `pins.updateDraft`: the draft toast ("New issue" with the severity chip)
 *   and the ghost ring follow (39 P1A board, cell A3);
 * - Publish: the saved issue's pin goes to `pins.commitDraft` only while that draft is still the viewer's latest (CC72:
 *   the viewer holds one draft and a commit for an earlier one would take the latest one's place). A save that lands
 *   after its draft was discarded and a new one placed is drawn with `pins.upsert` and the new draft stays. The lab then
 *   disarms, returns focus to the stage and says "Pin saved: {title}. Press C for the next pin." (39 M2A; the app shows
 *   no toast of its own);
 * - Cancel ends the draft (`pins.cancelDraft`); the lab removing the draft itself (Escape and Discard, Stop placing, a
 *   new model) ends the session, so the form closes;
 * - the form leaving by its own Cancel or "‹ Issues" (with or without its Discard question) also ends the lab's Place
 *   Pin, as the spot-move Discard ends the move (card 5.28, CC179; C8: the draft and its placing go together), with the
 *   lab's quiet `pins.stopPlace()` (2.67, 5.32): no line, and a selection or kept measurement above the tool is left
 *   alone. A Discard answering the lab's own Escape question keeps placing, as the lab does (one rung per press, 18.2B);
 * - `host.askDiscard`: the lab's Escape on a pin draft asks the form's own discard question (C8: one question, the
 *   app's), which asks only when something is typed;
 * - `host.submitDraft` (2.48, card 5.14; call 16): Enter over the viewer with the draft open runs the form's own
 *   Publish, its checks and its in-flight guard with it. The lab sends it only for a draft shown in the side card.
 *
 * Commit handling takes the pin view from the caller (`toPinView`, the pins service's `pinViewFromIssue` for the shown
 * scope, card 5.1), so the pins slice stays the one reader of an Issue's pin.
 */
import type { IssuePinSeverityWire, IssueProjectionWire } from '@/features/_shared'
import type { PinDraft, PinView, Severity, Viewer } from '@kyumi-ai/cad-engine'

import { pinGeometryFromDraft, type CadPinDraftGeometry } from './lib/pin-draft-geometry'
import { pinTargetLine } from './lib/pin-draft-words'

/** One draft from its placing click to Publish, Cancel or its removal. */
export interface CadPinDraftSession {
  /** Changes with each new draft, never with a move of the same draft. */
  id: number
  draft: PinDraft
  /** What Publish sends; null when the spot has no position or normal (the pin command needs both). */
  geometry: CadPinDraftGeometry | null
  fileVersionId: string
  /** About: the file, locked. */
  fileName: string
  /** About's target line ("15x5 (1 of 4), on a face"). */
  targetLine: string
  /** The form's first title: GD&T's Raise issue names the item (2.31); empty otherwise. */
  title: string
}

export interface CadPinDraftOptions {
  /** Live issue-creation capability; independent of comment and file-edit access. */
  canCreate?: () => boolean
  /** The model's file version now shown. */
  fileVersionId: () => string
  /** The model's file name, About's badge. */
  fileName: () => string
  /** A saved Issue's pin on the shown file version (the pins slice's `pinViewFromIssue` for its scope). */
  toPinView: (issue: IssueProjectionWire) => PinView | null
  /**
   * The New issue form's discard question (its guard: asks only when something is typed; true on Discard). Without one
   * a draft with a typed title is kept and any other is let go.
   */
  askDiscardQuestion?: () => Promise<boolean>
  /**
   * Leaving a spot move (the lab's Escape or Close on a Move spot): the app's own confirm, true on Discard (5.3 carry 7;
   * Opus visual re-review M2, CC33). Without one the move is kept: never `true` by default.
   */
  askSpotMoveDiscard?: () => Promise<boolean>
  /** An open GD&T bar (7.3b, PK12 A): the app's "Discard this change?", true on Discard. Without one the bar is kept. */
  askGdtDiscard?: () => Promise<boolean>
  /** The New issue form's Publish (5.14), for Enter over the viewer with the draft open. Without one, Enter does nothing. */
  submitForm?: () => void
  /** Where a failure nobody awaits is reported (a throwing viewer command). */
  report?: (error: unknown) => void
}

export interface CadPinDraft {
  /** Once, right after `createViewer` (2.31: a late subscriber hears no replay). */
  attach(viewer: Pick<Viewer, 'on' | 'commands'>): void
  session(): CadPinDraftSession | null
  /** For `useSyncExternalStore`: called when a session opens, moves or ends. */
  subscribe(listener: () => void): () => void
  /** The form's live values (its presentation change). */
  present(values: { title: string; severity: IssuePinSeverityWire | null }): void
  /** Publish landed with this Issue, from the form opened for `sessionId`. Returns the pin drawn, or null. */
  published(issue: IssueProjectionWire, sessionId: number): PinView | null
  /** The same with the pin already read (a project file's create then pin, `publishCadPinOnProjectFile`). */
  commit(view: PinView, sessionId: number): PinView
  /**
   * The form's Cancel, or its Discard: the draft goes and, unless this answers the lab's own Escape question, the lab's
   * Place Pin ends too (card 5.28).
   */
  cancel(sessionId?: number): void
  /** The host's `askDiscard` (`services.host.askDiscard`). */
  askDiscard(kind: 'pin-draft' | 'move-spot' | 'gdt'): Promise<boolean>
  /**
   * The host's `submitDraft` (`services.host.submitDraft`, 2.48; card 5.14): the form's Publish while this controller
   * holds a New issue draft; nothing with none (the fold's Place Pin has no form), after dispose, or with no form. A
   * throwing form is reported.
   */
  submit(): void
  dispose(): void
}

const LAB_SEVERITY: Record<IssuePinSeverityWire, Severity> = { crit: 'critical', maj: 'major', min: 'minor' }

export function createCadPinDraft(options: CadPinDraftOptions): CadPinDraft {
  const report = options.report ?? ((error: unknown) => (globalThis.reportError ?? console.error)(error))
  const listeners = new Set<() => void>()
  const releases: Array<() => void> = []
  let viewer: Pick<Viewer, 'on' | 'commands'> | null = null
  let current: CadPinDraftSession | null = null
  let typedTitle = false
  let nextId = 0
  let disposed = false
  // Card 5.28: the lab's own Escape question for a draft is out (its answer keeps placing, one rung per press).
  let labAsks = 0

  const notify = () => {
    for (const listener of [...listeners]) {
      try { listener() } catch (error) { report(error) }
    }
  }
  const command = (run: (commands: Viewer['commands']) => void) => {
    if (!viewer || disposed) return
    try { run(viewer.commands) } catch (error) { report(error) }
  }
  const close = () => {
    if (!current) return
    current = null
    typedTitle = false
    notify()
  }

  const open = (draft: PinDraft, raised: boolean, calloutId: string | undefined) => {
    const fileVersionId = options.fileVersionId()
    const moved = Boolean(current) && !raised && current!.fileVersionId === fileVersionId
    const title = moved ? current!.title : draft.title
    current = {
      id: moved ? current!.id : ++nextId,
      draft,
      geometry: pinGeometryFromDraft(draft, fileVersionId, calloutId),
      fileVersionId,
      fileName: options.fileName(),
      targetLine: pinTargetLine(draft.anchor),
      title,
    }
    if (!moved) typedTitle = Boolean(title.trim())
    notify()
  }

  const commit = (view: PinView, sessionId: number): PinView => {
    if (current && current.id === sessionId) {
      // The form's own draft: its pin takes the draft's place (the lab's line, disarm, focus to the stage).
      close()
      command((commands) => commands.pins.commitDraft(view))
    } else {
      // CC72: that draft is gone and another may be open; the saved pin is drawn and the newer draft stays.
      command((commands) => commands.pins.upsert(view))
    }
    return view
  }

  return {
    attach(next) {
      if (disposed || viewer) return
      viewer = next
      const guard = (subscribe: () => () => void) => {
        try { releases.push(subscribe()) } catch (error) { report(error) }
      }
      guard(() => next.on('pindraft', (event) => {
        if (options.canCreate?.() === false) {
          close()
          command((commands) => { commands.pins.stopPlace(); commands.pins.cancelDraft() })
          return
        }
        if (event.issueId) return // the fold's Place Pin for an existing issue: card 5.2b
        // GD&T's Raise issue names its callout on every `pindraft` of that draft, moves included (2.46): the latest is
        // kept with the draft and sent at Publish (5.13). Read behind a `typeof` guard: a package without it sends none.
        const calloutId = typeof event.calloutId === 'string' ? event.calloutId : undefined
        open(event.draft, event.raised === true, calloutId)
      }))
      // The lab removed the draft itself: Escape and Discard, Stop placing, a panel switch it asked about.
      guard(() => next.on('dirty', (event) => {
        if (current && event.kind !== 'pin-draft') close()
      }))
      // A new model drops the draft with the old one.
      guard(() => next.on('model', (event) => {
        if (event.state !== 'loading') return
        close()
      }))
    },
    session: () => current,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    present({ title, severity }) {
      if (!current) return
      typedTitle = Boolean(title.trim())
      command((commands) => commands.pins.updateDraft({ title, severity: severity ? LAB_SEVERITY[severity] : null }))
    },
    published(issue, sessionId) {
      const view = options.toPinView(issue)
      if (view) return commit(view, sessionId)
      // Saved, but with no pin on this file (the answer is the server's): the draft goes, the issue stays in the list.
      report(new Error(`Issue ${issue.id} was saved with no pin on file version ${options.fileVersionId()}.`))
      if (current?.id === sessionId) {
        close()
        command((commands) => commands.pins.cancelDraft())
      }
      return null
    },
    commit,
    cancel(sessionId) {
      if (!current || (sessionId !== undefined && current.id !== sessionId)) return
      close()
      // 5.28: the form left, so its placing goes with it, quietly (2.67's `stopPlace`, 5.32); not when this answers the
      // lab's own Escape question, which keeps placing. Place Pin already off (a draft left after it): the draft only.
      command((commands) => {
        if (labAsks === 0 && commands.pins.stopPlace()) return
        commands.pins.cancelDraft()
      })
    },
    async askDiscard(kind) {
      try {
        // The app's own questions (C8, one question, the app's): a spot move and an open GD&T bar ask the page-wide
        // confirm; with none to ask the work is kept (CC54), never let go by default (CC33).
        if (kind === 'gdt') return options.askGdtDiscard ? await options.askGdtDiscard() : false
        if (kind === 'move-spot') return options.askSpotMoveDiscard ? await options.askSpotMoveDiscard() : false
        if (!current) return true
        if (!options.askDiscardQuestion) return !typedTitle
        labAsks += 1
        try {
          return await options.askDiscardQuestion()
        } finally {
          labAsks -= 1
        }
      } catch (error) {
        report(error)
        return false
      }
    },
    submit() {
      if (options.canCreate?.() === false) return
      if (disposed || !current || !options.submitForm) return
      try { options.submitForm() } catch (error) { report(error) }
    },
    dispose() {
      if (disposed) return
      disposed = true
      for (const release of releases.splice(0)) {
        try { release() } catch (error) { report(error) }
      }
      viewer = null
      current = null
      listeners.clear()
    },
  }
}
