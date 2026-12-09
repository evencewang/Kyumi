import { useCallback, useContext, useEffect, useRef } from 'react'
import { UNSAFE_LocationContext, UNSAFE_NavigationContext } from 'react-router-dom'

import type { DraftSummary } from '@/features/drafts'
import {
  hasWorkspaceDeepLink,
  readWorkspaceDeepLink,
  releaseWorkspaceDeepLink,
  stripWorkspaceDeepLink,
  workspaceDeepLinkKey,
  type WorkspaceDeepLink,
} from '@/lib/workspace-deep-link'

import type { MasterNodeTreeRevisionRoute } from '../side-card/types'
import type { OpenUprevWindow } from './workspace-windows'

/**
 * The Queue's landing (R55, R145, R171): once the workspace has its tree the
 * link selects its node, shows the draft or the revision, opens its window,
 * and comes off the URL. It is read once, so Back never replays it, and an
 * unknown node or a malformed link lands on the project and opens nothing.
 */

/**
 * Where a revision or a draft stands: shown, still reading, or not there. A
 * shown revision carries the release the card is on its way to.
 */
type Showing =
  | { kind: 'shown'; releaseNodeId: string | null }
  | { kind: 'waiting' }
  | { kind: 'missing' }

export interface WorkspaceDeepLinkDoors {
  /** The tree's nodes; empty until the tree lands. */
  definitionsByPartId: Readonly<Record<string, { revisionNumber: number | null } | undefined>>
  /** The node the drafts door reads: the selection, as the stage has it. */
  draftsPartId: string | null
  /** The selected node's drafts and releases, as the stage reads them. */
  drafts: {
    drafts: readonly DraftSummary[]
    revisions: readonly { revisionNumber: number; releaseNodeId: string }[] | null
    revisionsStatus: 'none' | 'pending' | 'ready' | 'error'
    showDraft: (partId: string, draft: DraftSummary) => void
  }
  onRouteChange?: ((input: {
    partId: string
    occurrencePath: string | null
    revision: MasterNodeTreeRevisionRoute
    keepPlace?: boolean
  }) => void) | undefined
  openIssue: (threadId: string) => void
  /**
   * The Issue is open. The mention the link came from clears here, never on
   * the press (R171), and this is where 21's `POST /me/reads` goes.
   */
  onIssueOpened?: ((ids: { threadId: string; mentionId: string | null }) => void) | undefined
  openUprevWindow: OpenUprevWindow
  /** The node's places, as the tree gives them. */
  placesFor: (partId: string) => readonly string[]
  /** The place the selection stands on, or none. */
  selectedOccurrencePath: string | null
  selectPart: (partId: string) => void
  /** The node selected on one of its places, the way a rail row does it. */
  selectPlace: (partId: string, occurrencePath: string) => void
  /**
   * Where the side card stands: its place as the tree gives it, and the
   * release it is showing.
   */
  sideCardPlace: {
    partId: string | null
    occurrencePath: string | null
    revisionNodeId: string | null
  }
}

/** The doors the surface holds; the workspace hook supplies the rest. */
export type WorkspaceLandingDoors = Omit<WorkspaceDeepLinkDoors, 'drafts' | 'openUprevWindow'>

/**
 * Where the link's node settles. A node with one place settles on it; with
 * none or many the card stands where the selection does, which may be
 * nowhere.
 */
function placeFor(doors: WorkspaceDeepLinkDoors, partId: string): string | null {
  const places = doors.placesFor(partId)
  return places.length === 1 ? places[0]! : doors.selectedOccurrencePath
}

/** The node's drafts and releases have been read, or will not be. */
function settled(doors: WorkspaceDeepLinkDoors): boolean {
  return doors.drafts.revisionsStatus === 'ready' || doors.drafts.revisionsStatus === 'error'
}

function showDraft(link: WorkspaceDeepLink, doors: WorkspaceDeepLinkDoors, draftId: string): Showing {
  const draft = doors.drafts.drafts.find((candidate) => candidate.id === draftId)
  if (draft) {
    doors.drafts.showDraft(link.partId, draft)
    return { kind: 'shown', releaseNodeId: null }
  }
  return settled(doors) ? { kind: 'missing' } : { kind: 'waiting' }
}

function showRevision(link: WorkspaceDeepLink, doors: WorkspaceDeepLinkDoors, revisionNumber: number): Showing {
  // The node's own number is what it already shows.
  if (doors.definitionsByPartId[link.partId]?.revisionNumber === revisionNumber) {
    return { kind: 'shown', releaseNodeId: null }
  }
  const release = doors.drafts.revisions?.find((record) => record.revisionNumber === revisionNumber)
  if (release) {
    doors.onRouteChange?.({
      partId: link.partId,
      // The place the reader settled the node on, which is the place the card
      // is asked to stand on (R55).
      occurrencePath: placeFor(doors, link.partId),
      revision: { kind: 'node', nodeId: release.releaseNodeId },
      keepPlace: true,
    })
    return { kind: 'shown', releaseNodeId: release.releaseNodeId }
  }
  return settled(doors) ? { kind: 'missing' } : { kind: 'waiting' }
}

/**
 * The side card's own update follows the selection: the node's place, and
 * the release the link asked for, land a render or more after it. A layer
 * pushed before they do is wiped by them, so the issue waits for both.
 */
function cardSettled(
  link: WorkspaceDeepLink,
  doors: WorkspaceDeepLinkDoors,
  releaseNodeId: string | null,
): boolean {
  const place = doors.sideCardPlace
  if (place.partId !== link.partId) return false
  if (place.occurrencePath !== placeFor(doors, link.partId)) return false
  return !releaseNodeId || place.revisionNodeId === releaseNodeId
}

function openWindow(link: WorkspaceDeepLink, doors: WorkspaceDeepLinkDoors) {
  if (link.window.kind === 'issue') {
    doors.openIssue(link.window.threadId)
    doors.onIssueOpened?.({ threadId: link.window.threadId, mentionId: link.mentionId })
    return
  }
  const draftId = link.revision?.kind === 'draft' ? link.revision.draftId : undefined
  const requestId = link.window.requestId ?? undefined
  doors.openUprevWindow(link.window.kind, {
    partId: link.partId,
    ...(draftId ? { draftId } : {}),
    ...(requestId ? { requestId } : {}),
  })
}

/**
 * The router's navigator is its history, which carries the location it stands
 * on now, a render ahead of the one React has drawn. The public type does not
 * declare it, so it is read through a guard and falls back to the render's own
 * search.
 */
function liveLocation(navigator: unknown): { search?: string; hash?: string; state?: unknown } | null {
  if (!navigator || typeof navigator !== 'object' || !('location' in navigator)) return null
  const { location } = navigator as {
    location?: { search?: string; hash?: string; state?: unknown }
  }
  return location ?? null
}

/**
 * The search the workspace was opened on, and the replace that takes the link
 * back off it. The browse surface is mounted without a router in its own
 * tests, so the router is read through its contexts, which answer nothing
 * there, rather than through the hooks that insist on one.
 */
function useUrl() {
  const located = useContext(UNSAFE_LocationContext)
  const navigation = useContext(UNSAFE_NavigationContext)
  const navigator = navigation?.navigator
  const drawn = located?.location?.search ?? ''
  const drawnHash = located?.location?.hash ?? ''
  const drawnState = located?.location?.state ?? null
  /**
   * The strip runs on the search that stands when it runs, never the one the
   * render saw: the workspace writes its own selection between our renders,
   * and it must survive. Once the live search holds none of the link's
   * parameters the workspace has already replaced them, so there is nothing
   * to navigate away from. The hash and the history state the workspace wrote
   * go through with it: the router's own replace defaults both to empty, and
   * the selection it records lives in the state (R55).
   */
  const replaceSearch = useCallback((strip: (live: URLSearchParams) => string) => {
    const now = liveLocation(navigator)
    const live = new URLSearchParams(typeof now?.search === 'string' ? now.search : drawn)
    if (!hasWorkspaceDeepLink(live)) return false
    navigator?.replace(
      { search: strip(live), hash: typeof now?.hash === 'string' ? now.hash : drawnHash },
      now && 'state' in now ? now.state : drawnState,
    )
    return true
  }, [drawn, drawnHash, drawnState, navigator])
  return { search: drawn, replaceSearch }
}

/**
 * A tree read that never lands leaves the landing link nobody's: the
 * workspace takes the URL back rather than keeping the link on it, and the
 * incomplete-link rewrite, for the whole visit (R55).
 */
export function useWorkspaceDeepLinkEnd(ended: boolean) {
  const { search } = useUrl()
  useEffect(() => {
    if (!ended) return
    releaseWorkspaceDeepLink(workspaceDeepLinkKey(new URLSearchParams(search)))
    return () => releaseWorkspaceDeepLink(null)
  }, [ended, search])
}

export function useWorkspaceDeepLink(doors: WorkspaceDeepLinkDoors) {
  const { search, replaceSearch } = useUrl()
  const link = useRef<{ key: string; read: boolean; link: WorkspaceDeepLink | null } | null>(null)
  // The search the link was last taken from. The effect runs on every render
  // of the biggest surface in the app, and the search is read again only when
  // it has really changed, so a visit with no link parses nothing (code 12).
  const readFrom = useRef<string | null>(null)
  const selected = useRef(false)
  // The node has been ours once: the selection or the card stood on it.
  const landed = useRef(false)
  // The draft or the revision is shown once, whatever the renders the card
  // then takes to stand there.
  const shown = useRef<{ releaseNodeId: string | null } | null>(null)
  // The reader going leaves the link where it stands, unspent.
  useEffect(() => () => releaseWorkspaceDeepLink(null), [])

  // No dependency list: the landing takes as many renders as the node's
  // reads need, and every step past the first is guarded by a ref.
  useEffect(() => {
    // The link is taken from the search on whatever render first carries one:
    // the surface mounts after the project and tree reads, so it cannot count
    // on being there for the first. It is consumed exactly once, by its own
    // parameters: the workspace writes its selection beside it without making
    // it new, a second landing into a live mount is taken afresh, and the
    // same link on Back is not replayed (R55).
    if (readFrom.current !== search) {
      readFrom.current = search
      const params = new URLSearchParams(search)
      if (hasWorkspaceDeepLink(params)) {
        const key = workspaceDeepLinkKey(params)
        if (link.current?.key !== key) {
          link.current = { key, read: false, link: readWorkspaceDeepLink(params) }
          selected.current = false
          landed.current = false
          shown.current = null
        }
      }
    }
    const state = link.current
    if (!state || state.read) return
    const strip = () => {
      state.read = true
      // The link comes off the search the workspace stands on now, replaced,
      // so Back never replays it, and nothing but the link's own parameters
      // goes with it. It is the workspace's again only once it has really
      // left the URL: when the workspace replaced it away first, the render
      // that shows it gone is still to come.
      if (replaceSearch((live) => {
        const left = stripWorkspaceDeepLink(live).toString()
        return left ? `?${left}` : ''
      })) releaseWorkspaceDeepLink(state.key)
    }
    const open = state.link
    if (!open) {
      strip()
      return
    }
    const definitions = doors.definitionsByPartId
    // Nothing until the tree is there; then a node it does not hold opens
    // nothing.
    if (Object.keys(definitions).length === 0) return
    if (!definitions[open.partId]) {
      strip()
      return
    }
    if (!selected.current) {
      selected.current = true
      // A node with one place is selected on it, the way a rail row does it,
      // so the card stands on its place from the start.
      const places = doors.placesFor(open.partId)
      if (places.length === 1) doors.selectPlace(open.partId, places[0]!)
      else doors.selectPart(open.partId)
    }
    // Occurrence recovery empties the selection for a render or more and the
    // node comes back, so an empty selection only waits. The link is spent
    // once the node has been ours and the selection has since moved to
    // another: it comes off the URL and nothing else opens. A node that was
    // never ours is not spent that way, since the strip below reads
    // `landed`; it waits on the selection the step above asked for.
    if (doors.draftsPartId === open.partId || doors.sideCardPlace.partId === open.partId) {
      landed.current = true
    } else if (landed.current && doors.draftsPartId) {
      strip()
      return
    }
    // The node's drafts and releases are read off the selection: until it has
    // moved there is nothing of this node's to show.
    if (doors.draftsPartId !== open.partId) return
    if (!shown.current) {
      // A window that reads its own ask arrives with no revision: there is
      // nothing of the node's to show first.
      const showing: Showing = open.revision === null
        ? { kind: 'shown', releaseNodeId: null }
        : open.revision.kind === 'draft'
          ? showDraft(open, doors, open.revision.draftId)
          : showRevision(open, doors, open.revision.revisionNumber)
      if (showing.kind === 'waiting') return
      shown.current = {
        releaseNodeId: showing.kind === 'shown' ? showing.releaseNodeId : null,
      }
    }
    // The issue opens last, on a card that has settled on the node's place
    // and on the revision the issue was raised on.
    if (open.window.kind === 'issue'
      && !cardSettled(open, doors, shown.current.releaseNodeId)) return
    // A draft or a revision that is not there any more still opens the
    // window: the server and the window are the judge (principle 13).
    openWindow(open, doors)
    strip()
  })
}
