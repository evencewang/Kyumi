import type { QueryClient } from '@tanstack/react-query'

import { partTreeKey } from '@/features/_shared'
import { fetchCadBundleThumbnail, type CadBundleThumbnail } from '@/features/cad-bundle-thumbnail'
import { fetchPartRuntime } from '@/features/parts'

import type { MasterNodeTreePartAggregate } from '../../side-card'
import type { MasterNodeTreeRevisionSummaryTarget } from '../../lib/revision-summary-query'

// Card 4.13 (49.6, round 49 final picks, 58.3, 58.4, 58.14 A): the node card's picture on hover. The numbers are
// the picked board's (port-mockups/round49/picked/node-card-hover/picked.js): design A, animation A.

/** The wait between the pointer entering the card and the picture showing; a timer, not a transition delay. */
export const HOVER_PICTURE_DELAY_MS = 800
/**
 * The rest before the read starts, cancelled on leave: a pointer sweeping across the tree sends nothing, and a normal
 * answer still lands well inside the 800 ms wait.
 */
export const HOVER_PICTURE_DWELL_MS = 200
/**
 * Animation A: opacity only, in 150 ms, out 100 ms, on --k-ease-out-quad; the picture area a fixed 156 px (174 px
 * with its padding). The CSS (browse-stage.css) holds those; the way out is also the card's unmount timer.
 */
export const HOVER_PICTURE_OUT_MS = 100
/** The 8 px gap between the card and its preview (--k-space-8). */
export const HOVER_PICTURE_GAP_PX = 8

/** Reads a card's picture: the url of the thumbnail of the revision the card shows, or null when it has none. */
export type MasterNodeTreeHoverPictureLoad = () => Promise<string | null>

/**
 * The model file of the revision the card shows: the release node's promoted check-in, its model row (the side card
 * preview's own choice, card 4.11). Null for a node with no such revision or no model.
 */
export function hoverPictureFileVersionId(
  part: MasterNodeTreePartAggregate,
  releaseNodeId: string,
): string | null {
  const node = part.nodes.find((candidate) => candidate.id === releaseNodeId)
  if (!node?.promotedCheckinId) return null
  const checkin = node.checkins.find((candidate) => candidate.id === node.promotedCheckinId)
  return checkin?.files.find((file) => file.role === 'model')?.fileVersionId ?? null
}

export interface HoverPictureReaders {
  readPart: (partId: string, signal?: AbortSignal) => Promise<MasterNodeTreePartAggregate>
  readThumbnail: (fileVersionId: string, signal?: AbortSignal) => Promise<CadBundleThumbnail>
}

const DEFAULT_READERS: HoverPictureReaders = {
  readPart: fetchPartRuntime,
  readThumbnail: (fileVersionId, signal) => fetchCadBundleThumbnail(fileVersionId, signal),
}

/** A thumbnail link is short-lived: a read is reused for a minute of hovers, then read again. */
const THUMBNAIL_STALE_MS = 60 * 1000
/**
 * A ready model's thumbnail may land a few seconds after the model (open-importing-projects D10): for this long after
 * the page first saw the model ready with none, that answer is not kept. After it, a missing thumbnail is accepted
 * (decision 17) and the answer is kept like any other, so a model that never gets one is not read on every hover.
 */
const THUMBNAIL_WAIT_MS = 20 * 1000
/** When the page first saw each model (by file version) ready with no thumbnail. */
const waitingSince = new Map<string, number>()

function hoverPictureThumbnailKey(fileVersionId: string) {
  return ['master-node-tree', 'hover-picture', fileVersionId] as const
}

/** How long a thumbnail answer is reused for: a failed read and a young "ready, none yet" not at all. */
function thumbnailStaleTime(fileVersionId: string, data: CadBundleThumbnail | undefined): number {
  if (data?.kind !== 'none') return THUMBNAIL_STALE_MS
  if (data.status === 'unreadable') return 0
  if (data.status !== 'ready') return THUMBNAIL_STALE_MS
  const since = waitingSince.get(fileVersionId)
  return since !== undefined && Date.now() - since < THUMBNAIL_WAIT_MS ? 0 : THUMBNAIL_STALE_MS
}

/**
 * The picture for one card: the Part read through the shared `part-tree` cache (the side card's own entry, so a
 * hover and a selection read once between them), then the bundle's thumbnail without queuing a conversion (4.11,
 * CC48, CC79). Every failure is "no picture": a card never shows an error for a missing picture.
 */
export async function loadHoverPicture(
  queryClient: QueryClient,
  target: MasterNodeTreeRevisionSummaryTarget | null,
  readers: HoverPictureReaders = DEFAULT_READERS,
): Promise<string | null> {
  if (!target) return null
  try {
    const part = await queryClient.ensureQueryData({
      queryKey: partTreeKey(target.partId),
      queryFn: ({ signal }) => readers.readPart(target.partId, signal),
    })
    const fileVersionId = hoverPictureFileVersionId(part, target.releaseNodeId)
    if (!fileVersionId) return null
    const thumbnail = await queryClient.fetchQuery({
      queryKey: hoverPictureThumbnailKey(fileVersionId),
      queryFn: ({ signal }) => readers.readThumbnail(fileVersionId, signal),
      // A failed read (a network blip) is not kept, nor, for its first 20 s, a ready model whose thumbnail has not
      // landed yet: the next hover asks again.
      staleTime: (query) => thumbnailStaleTime(fileVersionId, query.state.data),
    })
    if (thumbnail.kind === 'none' && thumbnail.status === 'ready' && !waitingSince.has(fileVersionId)) {
      waitingSince.set(fileVersionId, Date.now())
    }
    return thumbnail.kind === 'thumbnail' ? thumbnail.url : null
  } catch {
    return null
  }
}

/** A link that stopped working is forgotten, so the next hover reads a fresh one. */
export function forgetHoverPicture(queryClient: QueryClient, url: string): void {
  queryClient.removeQueries({
    queryKey: ['master-node-tree', 'hover-picture'],
    predicate: (query) => {
      const data = query.state.data as CadBundleThumbnail | undefined
      return data?.kind === 'thumbnail' && data.url === url
    },
  })
}
