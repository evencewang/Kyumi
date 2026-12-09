export type WorkspaceLocation =
  /**
   * The Product Tree. Two panes, and `selectedPartId` is which row the right
   * one is drawn for — a *selection*, not a destination: the page stays put and
   * repaints. Absent means the root Assembly, so the right pane is never blank
   * and an unadorned `/project/:id` is still the canonical URL.
   *
   * Deliberately not the `part` parameter that `{kind:'part'}` uses. They are
   * different states — pointing at a row versus having its Versions open — and
   * one parameter could not tell the level apart on reload.
   */
  | {
      kind: 'parts'
      selectedPartId?: string
      /**
       * The selected occurrence row (change 4) — the serialized occurrence
       * path, ADDITIVE to the legacy `selectedPartId`. The legacy parameter
       * keeps its Part-ID meaning untouched; this one exists because a Part
       * ID cannot name one of several occurrences. Never both authoritative
       * at once: when present, this is the selection.
       */
      selectedOccurrence?: string
    }
  | { kind: 'part'; partId: string; occurrenceOrigin?: string }
  | { kind: 'node'; partId: string; nodeId: string; occurrenceOrigin?: string }
  | {
      kind: 'snapshot'
      partId: string
      nodeId: string
      checkinId: string
      occurrenceOrigin?: string
    }
  | {
      kind: 'file'
      partId: string
      nodeId: string
      checkinId: string
      fileId: string
      fileVersionId: string
      /**
       * The Product Tree occurrence Versions was opened FROM (change 4).
       * The destination identity stays the Part; this is only the exact row
       * Back returns to while it still resolves. Deliberately absent from
       * every location KEY: the same Versions destination reached from two
       * occurrences is one screen, not two history entries.
       */
      occurrenceOrigin?: string
    }
  | { kind: 'project-file'; fileId: string; fileVersionId: string }
  | { kind: 'project-comments' }

export type WorkspaceLocationIssue = 'incomplete-link'

/**
 * A revision trip (the viewer's "Open rev N", 39 P4A; PK17 A): the history entry the trip pushes carries it, so the
 * browser's Back returns to the revision it came from like the header's "‹ Back to Rev M", Forward takes the trip
 * again, and a reload on rev N keeps its way back (history state survives a reload, as `workspaceIssue` does).
 */
export interface WorkspaceRevisionTrip {
  /** The trip's own id: the viewer turns to the pin once per arrival at it (Open rev N, Forward, a reload). */
  id: string
  /** The Issue the trip carries, open in the card on both revisions. */
  issueId: string
  /** The file the trip started from, and its revision: where "‹ Back to Rev M" returns. */
  home: Extract<WorkspaceLocation, { kind: 'file' }>
  homeRevision: number
  /** The revision on show and its model's file version. */
  toRevision: number
  toFileVersionId: string
  /** The carried Issue's own revision node: rev N reads it there (R189; 5.11b review fix 1). Null when unknown. */
  issueNodeId: string | null
  /**
   * The camera the person left rev M's model in (card 5.11c; CC131, 2.56): "‹ Back to Rev M" and the browser's Back
   * open rev M in it. Written on each departure from rev M while its model is on screen (Open rev N, Forward); kept by
   * a trip from a trip and through a reload. Absent or null: rev M opens in the new-model camera (PK9 A).
   */
  homeCamera?: WorkspaceViewerCamera | null
}

/**
 * A viewer camera as history state keeps it: the lab's `CameraState` (2.56, `commands.camera.get()`), plain JSON in the
 * model's world mm. Declared here so the navigation stays free of the viewer package; the shapes match.
 */
export interface WorkspaceViewerCamera {
  position: { x: number; y: number; z: number }
  target: { x: number; y: number; z: number }
  up: { x: number; y: number; z: number } | null
  zoom: number | null
  projection: 'orthographic' | 'perspective' | null
}

export interface ParsedWorkspaceLocation {
  location: WorkspaceLocation
  issue: WorkspaceLocationIssue | null
}

export type WorkspaceLevel =
  | 'parts'
  | 'versions'
  | 'comments'
  | 'project-comments'

export type WorkspaceTransitionDirection = -1 | 0 | 1

export interface PendingWorkspaceCommentTarget {
  fileVersionId: string | null
  focusId?: string
  snapshotScope?: {
    partId: string
    checkinId: string
  } | null
}
