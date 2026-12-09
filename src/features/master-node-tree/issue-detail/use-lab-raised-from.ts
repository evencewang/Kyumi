import { useEffect, useState } from 'react'
import type { AnnotationView, PinView } from '@kyumi-ai/cad-engine'

import type { IssueProjectionWire } from '@/features/_shared'
import { issueCalloutLink, type RevisionStop } from '@/features/cad-viewer-pins'

/**
 * The opened Issue's "Raised from {name}" line on 3D (card 5.13; batch-1 R6 13A, G14 A, R4 8B, R4 10A, R4 12A, calls
 * 10 and 13): the GD&T callout the Issue was raised from, named as the lab names it. On the model shown the name is the
 * viewer's own (`commands.annotations.nameOf`) and the line lights the callout; on another revision's model it reads
 * "… on rev {N}", as plain words. The name follows the callout, never the Issue's title; with the callout gone the line
 * goes.
 */
export interface LabRaisedFrom {
  /** "Raised from Datum A", or "Raised from Datum A on rev 2". */
  words: string
  /** Lights the callout (`commands.annotations.light`); null on another revision, where it is plain words (call 13). */
  light: (() => void) | null
}

/** The words (R4 12A; 4.12b's "version" on a project file). */
export function raisedFromWords(name: string, on?: { revision: number; word: 'rev' | 'version' } | null): string {
  return on ? `Raised from ${name} on ${on.word} ${on.revision}` : `Raised from ${name}`
}

/**
 * The revision the pin sits on: the list's own read, as the pin line's "Pinned on rev N" names it (5.11b); else the
 * Issue's `pinned_on_revision`, or on a project file its `pinned_on_version` (3.11b, 3.11d). Null when neither says.
 */
function revisionOn(
  stop: Pick<RevisionStop, 'revision' | 'word'> | null,
  issue: Pick<IssueProjectionWire, 'pinned_on_revision' | 'pinned_on_version'>,
): { revision: number; word: 'rev' | 'version' } | null {
  if (stop) return { revision: stop.revision, word: stop.word ?? 'rev' }
  if (typeof issue.pinned_on_revision === 'number') return { revision: issue.pinned_on_revision, word: 'rev' }
  if (typeof issue.pinned_on_version === 'number') return { revision: issue.pinned_on_version, word: 'version' }
  return null
}

/** What the line reads from the host's pins (`host-pins.ts`). */
export interface LabRaisedFromHost {
  pinOf(issueId: string): PinView | null
  calloutName(calloutId: string): string | null
  lightCallout(calloutId: string): boolean
  calloutOn(fileVersionId: string, calloutId: string, signal?: AbortSignal): Promise<AnnotationView | null>
  nameOfCallout(item: AnnotationView): string | null
}

type Held = { key: string; item: AnnotationView | null }

/**
 * The line for the opened Issue, or null. `listFileVersionId` is the file version whose list the card shows (the one
 * being opened), `shownFileVersionId` the one whose model is on screen; `revisionOf` names another model's revision as
 * the pin line's "Pinned on rev N" does (the list's own read). `calloutsVersion` moves when the viewer's callouts or
 * Settings' Length may have changed. Another revision's callouts are read once per opened Issue, not per render.
 */
export function useLabRaisedFrom(input: {
  host: LabRaisedFromHost | null
  issue: IssueProjectionWire | null
  listFileVersionId: string | null
  shownFileVersionId: string | null
  revisionOf: (issueId: string) => Pick<RevisionStop, 'revision' | 'word'> | null
  calloutsVersion: number
  report?: (error: unknown) => void
}): LabRaisedFrom | null {
  const { host, issue, listFileVersionId, shownFileVersionId } = input
  // The pin drawn here is what the lab counts (the pushed `PinView.calloutId`); otherwise the Issue's own pin row.
  const here = host && issue ? host.pinOf(issue.id) : null
  const link = !host || !issue ? null
    : here ? (here.calloutId && shownFileVersionId ? { calloutId: here.calloutId, fileVersionId: shownFileVersionId } : null)
      : issueCalloutLink(issue)
  const elsewhere = Boolean(link && listFileVersionId && link.fileVersionId !== listFileVersionId)
  // Another revision's callout: read once for this Issue, its pin's file version and callout.
  const key = elsewhere && issue && link ? JSON.stringify([issue.id, link.fileVersionId, link.calloutId]) : null
  const [held, setHeld] = useState<Held | null>(null)
  const report = input.report
  useEffect(() => {
    if (!key || !host || !link) return undefined
    const controller = new AbortController()
    host.calloutOn(link.fileVersionId, link.calloutId, controller.signal).then(
      (item) => { if (!controller.signal.aborted) setHeld({ key, item }) },
      (error: unknown) => {
        if (controller.signal.aborted) return
        setHeld({ key, item: null })
        ;(report ?? ((reason: unknown) => (globalThis.reportError ?? console.error)(reason)))(error)
      },
    )
    return () => controller.abort()
    // The key holds the Issue, the file version and the callout: one read per opened Issue.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, host])
  // Read at each render: a rename, a delete, its Undo and a Length change move `calloutsVersion`.
  void input.calloutsVersion
  if (!host || !issue || !link || !listFileVersionId) return null
  if (!elsewhere) {
    // This model's callout, once its model is on screen (while it loads, the viewer holds the last model's callouts).
    if (shownFileVersionId !== listFileVersionId) return null
    const name = host.calloutName(link.calloutId)
    if (!name) return null
    const { calloutId } = link
    return { words: raisedFromWords(name), light: () => { host.lightCallout(calloutId) } }
  }
  const on = revisionOn(input.revisionOf(issue.id), issue)
  const item = held?.key === key ? held.item : null
  const name = item ? host.nameOfCallout(item) : null
  return name && on ? { words: raisedFromWords(name, on), light: null } : null
}
