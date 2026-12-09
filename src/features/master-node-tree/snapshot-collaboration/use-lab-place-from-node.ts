// The node side card's "Place Pin" on a 3D screen (card 5.11c; 5.7's 39 R7A, 38.9A, pins board 5): the side card asks
// for a pin on an Issue with none (the app's placement intent: a publication for an existing Issue, or the older
// placement with its ask), and the viewer opens ready to place. The lab viewer draws no app placement, so the intent is
// handed to the lab's own placing for that Issue, the fold's Place Pin path (39 R6A, 5.11b): the Issue opens in the
// card, and once the model and its list are on screen and its pin line reads "No pin on this file" with Place Pin, the
// lab's placing is armed for it (`startPlace({ issueId })`). The click saves at once through the pins service; the
// save, Escape, Stop placing or a refused save ends the lab's placing, and with it the app's intent.

import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import type { Viewer } from '@kyumi-ai/cad-engine'

import type { HostPins } from '@/components/workspace/lab-viewer/host-pins'
import type { IssueProjectionWire } from '@/features/_shared'

import type { LabPinLine } from '../issue-detail/lab-pin-line'
import type {
  MasterNodeTreeIssuePinPlacement,
  MasterNodeTreeIssuePublicationPlacement,
  MasterNodeTreeSnapshotTarget,
} from './types'

/** The intent the side card handed over, as one key per intent and the Issue it pins. */
interface NodePlaceIntent {
  key: string
  issueId: string
  /** A publication for an existing Issue (the Issue had no pin when asked), or the older placement with its ask. */
  kind: 'publication' | 'placement'
}

// One key per placement's ask (the older placement has no intent id of its own).
const askIds = new WeakMap<object, number>()
let nextAskId = 0
const askKey = (ask: object) => {
  let id = askIds.get(ask)
  if (id === undefined) {
    id = ++nextAskId
    askIds.set(ask, id)
  }
  return id
}

export function nodePlaceIntent(input: {
  publication?: MasterNodeTreeIssuePublicationPlacement
  placement?: MasterNodeTreeIssuePinPlacement
}): NodePlaceIntent | null {
  const { publication, placement } = input
  if (publication) {
    return publication.kind === 'existing' && !publication.temporaryGeometry
      ? { key: `publication:${publication.intentId}`, issueId: publication.issueId, kind: 'publication' }
      : null
  }
  // The older placement: an Issue's own ask (a new Issue's has no focus). A moved pin's reads "Pinned on this model"
  // or where it is, never "No pin on this file", so it is never armed here.
  if (placement?.ask && placement.focusIssueId && !placement.held) {
    return { key: `placement:${askKey(placement.ask)}`, issueId: placement.focusIssueId, kind: 'placement' }
  }
  return null
}

export function useLabPlaceFromNode(input: {
  /** The lab viewer on a 3D screen, and its pins; null elsewhere (2D, no model, no Issue content). */
  viewer: Viewer | null
  pins: HostPins | null
  target: MasterNodeTreeSnapshotTarget
  publication?: MasterNodeTreeIssuePublicationPlacement
  placement?: MasterNodeTreeIssuePinPlacement
  /** The Issue open in the card, and its pin line as the lab list reads it (null while not known). */
  openIssueId: string | null
  pinLine: LabPinLine | null
  /** Whether this file takes a pin for the open Issue, and why Place Pin is dead (the foot's own reasons). */
  placeOffered: boolean
  placeDisabledReason: string | null
  openIssue: (issue: IssueProjectionWire) => void
  findIssue: (issueId: string) => IssueProjectionWire | null
  /** The lab list as last read (a new value on each read): the Issue to open may arrive with a later read. */
  listState: unknown
}): {
  /** An intent not yet handed to the lab: Escape ends it (the app's own placement rung). */
  cancelPending: (() => void) | null
} {
  const intent = input.viewer && input.pins && input.target.mode === '3d'
    ? nodePlaceIntent({ publication: input.publication, placement: input.placement })
    : null
  const latest = useRef(input)
  useLayoutEffect(() => { latest.current = input })
  // The intent handed to the lab (armed), and the one whose Issue was asked to open.
  const armed = useRef<string | null>(null)
  const opened = useRef<string | null>(null)
  const chose = useRef<string | null>(null)
  // The intent whose Issue the card has shown: leaving it before placing is armed ends the intent (5.11c review fix 1).
  const reached = useRef<string | null>(null)

  /** Ends the app's intent, if it is still the one given. */
  const end = useCallback((given: NodePlaceIntent) => {
    const { publication, placement } = latest.current
    const now = nodePlaceIntent({ publication, placement })
    if (now?.key !== given.key) return
    try {
      if (given.kind === 'publication') publication?.onCancel()
      else placement?.onCancel()
    } catch (error) {
      (globalThis.reportError ?? console.error)(error)
    }
  }, [])

  const key = intent?.key ?? null
  const issueId = intent?.issueId ?? null
  const kind = intent?.kind ?? null
  const viewer = input.viewer
  // The lab's placing ends with the save (its draft committed), Escape, Stop placing or a refused save: any `dirty` that
  // is neither the armed placing nor its draft. Heard for the intent's whole life, from before it is armed.
  useEffect(() => {
    if (!key || !issueId || !kind || !viewer) return
    const given: NodePlaceIntent = { key, issueId, kind }
    try {
      return viewer.on('dirty', (event) => {
        if (armed.current !== key || event.kind === 'placing' || event.kind === 'pin-draft') return
        end(given)
      })
    } catch (error) {
      (globalThis.reportError ?? console.error)(error)
      return undefined
    }
  }, [end, issueId, key, kind, viewer])

  const chooserOpen = Boolean(input.publication?.chooserOpen)
  const lineKind = input.pinLine?.kind ?? null
  const armable = lineKind === 'none' && input.placeOffered && !input.placeDisabledReason
  const openIssueId = input.openIssueId
  const listState = input.listState
  useEffect(() => {
    if (!key) {
      armed.current = null
      opened.current = null
      chose.current = null
      reached.current = null
      return
    }
    if (!issueId || !kind || armed.current === key) return
    const given: NodePlaceIntent = { key, issueId, kind }
    const { pins, publication, target } = latest.current
    if (!viewer || !pins) return
    // "Opens the viewer ready to place": on the lab screen the model on show is the file (R326 opens the model when
    // both are there), so the chooser takes it rather than asking.
    if (given.kind === 'publication' && chooserOpen && publication) {
      const choice = publication.choices.find((candidate) => candidate.enabled
        && candidate.target.fileVersionId === target.fileVersionId && candidate.target.mode === target.mode)
      if (choice && chose.current !== key) {
        chose.current = key
        publication.onChoose(choice.target)
      }
      return
    }
    if (openIssueId !== issueId) {
      // The person moved on to another Issue before placing was armed: as Escape would, the intent ends, so coming
      // back later only to read it arms nothing.
      if (reached.current === key) {
        end(given)
        return
      }
      if (opened.current === key) return
      const issue = latest.current.findIssue(issueId)
      if (!issue) return
      opened.current = key
      latest.current.openIssue(issue)
      return
    }
    reached.current = key
    // Until the model on screen and its list have read, where the pin is is not known (the viewer still loads).
    if (!lineKind) return
    if (!armable) {
      // The Issue took a pin meanwhile (another person, another tab), or this file takes none: nothing to place. The
      // older placement (a moved pin's) is left as it is.
      if (given.kind === 'publication') end(given)
      return
    }
    armed.current = key
    if (!pins.placePin(issueId)) {
      armed.current = null
      end(given)
    }
  }, [armable, chooserOpen, end, issueId, key, kind, lineKind, listState, openIssueId, viewer])

  return {
    // Escape before the lab's placing is armed (the model still loads): the intent ends and nothing arms later. Once
    // armed, the lab's own Escape rung ends it.
    cancelPending: intent ? () => { if (armed.current !== intent.key) end(intent) } : null,
  }
}
