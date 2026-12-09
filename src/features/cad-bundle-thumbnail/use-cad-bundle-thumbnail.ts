import { useCallback, useEffect, useState } from 'react'

import type { CommandTransport } from '@/features/_shared'

import { fetchCadBundleThumbnail } from './cad-bundle-thumbnail-runtime-client'

export type CadBundleThumbnailState =
  | { status: 'loading'; url: null }
  | { status: 'shown'; url: string }
  | { status: 'none'; url: null }

/**
 * When a ready bundle has no thumbnail yet, it is read again this long after that answer, at most twice: the
 * thumbnail may land a few seconds after the model is ready (D60 decision 6; open-importing-projects design D10), and a
 * missing one is accepted (decision 17). About 6 and 15 seconds after the first such answer.
 */
const THUMBNAIL_REREAD_GAPS_MS = [6_000, 9_000] as const

/**
 * A model's thumbnail for a card, a preview or a hero (cad-lab-port-v2 4.11, CC79): the bundle read once per
 * mount (and again only for another file version), kept for the mount's life; no polling, no progress. A ready bundle
 * with no thumbnail yet is read again at about 6 and 15 seconds, then left (open-importing-projects D10). `none`
 * is the neutral placeholder's cue: no bundle yet, no picture, or a read that failed. `onImageError` turns a
 * link that stopped working (the links are short-lived) into the placeholder too.
 */
export function useCadBundleThumbnail(
  fileVersionId: string | null | undefined,
  transport?: CommandTransport,
): CadBundleThumbnailState & { onImageError: () => void } {
  const [state, setState] = useState<{ id: string | null; value: CadBundleThumbnailState }>(
    { id: null, value: { status: 'none', url: null } },
  )

  useEffect(() => {
    if (!fileVersionId) return undefined
    const controller = new AbortController()
    let reread: ReturnType<typeof setTimeout> | undefined
    // Until the first read answers, the value below reads 'loading' (the state still names the previous file version).
    const read = (rereads: number) => {
      fetchCadBundleThumbnail(fileVersionId, controller.signal, transport).then(
        (thumbnail) => {
          if (controller.signal.aborted) return
          setState({
            id: fileVersionId,
            value: thumbnail.kind === 'thumbnail' ? { status: 'shown', url: thumbnail.url } : { status: 'none', url: null },
          })
          // Only a ready answer with no picture is read again; any other answer ends the reads.
          const gap = THUMBNAIL_REREAD_GAPS_MS[rereads]
          if (thumbnail.kind === 'none' && thumbnail.status === 'ready' && gap !== undefined) {
            reread = setTimeout(() => read(rereads + 1), gap)
          }
        },
        () => {
          if (!controller.signal.aborted) setState({ id: fileVersionId, value: { status: 'none', url: null } })
        },
      )
    }
    read(0)
    return () => {
      controller.abort()
      clearTimeout(reread)
    }
  }, [fileVersionId, transport])

  const onImageError = useCallback(() => {
    setState((current) => ({ id: current.id, value: { status: 'none', url: null } }))
  }, [])

  const value: CadBundleThumbnailState = !fileVersionId
    ? { status: 'none', url: null }
    : state.id === fileVersionId ? state.value : { status: 'loading', url: null }
  return { ...value, onImageError }
}
