import type { CommandTransport } from '@/features/_shared'
import { parseCadBundleRead, readCadBundle, type CadBundleRead } from '@/features/cad-bundle'

// cad-lab-port-v2 card 4.11 (R3-5A, CC21, CC48, CC79): a model's thumbnail is the lab bundle's `thumbnail.png`,
// read from `GET /v1/files/{fv}/cad-bundle?queue=false` through the one bundle-read parser (feature `cad-bundle`). The
// non-queuing form never starts a conversion (only a viewer's open does). Only a ready bundle with a thumbnail has a
// picture; `preparing` and every other answer mean "no thumbnail yet" (CC79), and the caller draws its placeholder.

export type CadBundleThumbnail =
  | { kind: 'thumbnail'; url: string }
  | { kind: 'none'; status: CadBundleRead['status'] | 'unreadable' }

/** The read's picture, if it has one. `stale` (a bundle made by an older converter, still served) keeps its
 * thumbnail. */
export function thumbnailOf(read: CadBundleRead): CadBundleThumbnail {
  return (read.status === 'ready' || read.status === 'stale') && read.thumbnail
    ? { kind: 'thumbnail', url: read.thumbnail.url }
    : { kind: 'none', status: read.status }
}

/** An answer the parser refuses is "no thumbnail" too: a card never shows an error for a missing picture. */
export function thumbnailFromBundleRead(value: unknown): CadBundleThumbnail {
  try {
    return thumbnailOf(parseCadBundleRead(value))
  } catch {
    return { kind: 'none', status: 'unreadable' }
  }
}

export async function fetchCadBundleThumbnail(
  fileVersionId: string,
  signal?: AbortSignal,
  transport?: CommandTransport,
): Promise<CadBundleThumbnail> {
  try {
    return thumbnailOf(await readCadBundle(fileVersionId, signal, transport, { queue: false }))
  } catch (error) {
    if (signal?.aborted) throw error
    return { kind: 'none', status: 'unreadable' }
  }
}
