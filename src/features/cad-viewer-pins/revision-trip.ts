/**
 * "Pinned on rev N" (cards 5.6 and 5.11b; 39 P4A, 28.7A, 31.10A, 20.6B; PK9 A, PK16 A, PK17 A): an Issue pinned on an
 * older revision's model. Its tile on rev M opens the Issue with no turn (5.2a); the opened Issue's pin line reads
 * "Pinned on rev N" with "Open rev N", which loads rev N in the same viewer with the Issue still open and turns to its
 * pin once it is on screen; the header then shows "‹ Back to Rev M". That button, or the browser's Back (the trip is a
 * history entry of its own, PK17 A), reloads rev M with the same Issue open and no turn (PK9 A). On rev N its own pins
 * keep Move spot and Reset head like anywhere else (PK16 A: their `canMove` as read).
 *
 * No React and no routing here: the words, and the rule for where a trip goes in the history. The host keeps the
 * trip in the history entry (so Back, Forward and a reload find it) and loads the file version it names; the turn to
 * the pin is the host pins' `turnOnArrival`.
 */

import type { CameraState } from '@kyumi-ai/cad-engine'

/**
 * One end of a trip: a revision's model. On a project file (no revisions) the number is the file's version and
 * `word` is 'version' (2.9b, 3.11d, PK3: "Pinned on version N"); a part revision's reads 'rev' (the default).
 */
export interface RevisionStop {
  revision: number
  fileVersionId: string
  word?: 'rev' | 'version'
  /**
   * The Issue's own revision node (its `release_node_id`; 5.11b review fix 1). A "Pinned on rev N" Issue is carried:
   * it belongs to rev M and only its pin sits on rev N's model (R189), so rev N reads it under this node.
   */
  issueNodeId?: string | null
}

/** The pin line's words on an older revision's Issue (pins board 3, "The opened issue on rev 3"; W18 for "version"). */
export const pinnedOnRevisionWords = (revision: number, word: 'rev' | 'version' = 'rev') => `Pinned on ${word} ${revision}`
/** The pin line's button that takes the trip. */
export const openRevisionLabel = (revision: number, word: 'rev' | 'version' = 'rev') => `Open ${word} ${revision}`
/** The header's way back while on a trip (pins board 3, "The way back"). */
export const backToRevisionLabel = (revision: number, word: 'rev' | 'version' = 'rev') =>
  `‹ Back to ${word === 'version' ? 'Version' : 'Rev'} ${revision}`

/** A trip as the history entry holds it; `Home` is the host's own location of the file the trip started from. */
export interface RevisionTripStep<Home> {
  /** The trip's own id, new for each "Open rev N": the model turns to the pin once per arrival at it. */
  id: string
  issueId: string
  home: Home
  homeRevision: number
  toRevision: number
  toFileVersionId: string
  /** The carried Issue's own revision node (see `RevisionStop.issueNodeId`). */
  issueNodeId: string | null
  /**
   * The camera the person left the home's model in (card 5.11c; CC131, 2.56's `commands.camera.get()`): the way back
   * opens the home in it. Set by the host once the trip is on show; a trip from a trip keeps the first home's.
   */
  homeCamera?: CameraState | null
}

/**
 * "Open rev N" from where the viewer is: from the Issue's own revision a trip pushes one history entry; from a trip
 * (an Issue on rev N pinned on a still older revision) the first home stays and the one entry is replaced, so "‹ Back
 * to Rev M" and the browser's Back both return to where the person started (5.6).
 */
export function nextRevisionTrip<Home>(input: {
  id: string
  issueId: string
  to: RevisionStop
  /** The trip on show, or null on the Issue's own revision. */
  current: RevisionTripStep<Home> | null
  /** Where the viewer is now: its location and revision. */
  here: { home: Home; revision: number }
}): { trip: RevisionTripStep<Home>; replace: boolean } {
  const { current } = input
  return {
    trip: {
      id: input.id,
      issueId: input.issueId,
      home: current ? current.home : input.here.home,
      homeRevision: current ? current.homeRevision : input.here.revision,
      toRevision: input.to.revision,
      toFileVersionId: input.to.fileVersionId,
      issueNodeId: input.to.issueNodeId ?? null,
      // The first home stays, and so does the camera it was left in (5.11c).
      ...(current?.homeCamera ? { homeCamera: current.homeCamera } : {}),
    },
    replace: current !== null,
  }
}
