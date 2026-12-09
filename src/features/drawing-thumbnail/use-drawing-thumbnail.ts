import { useCallback, useEffect, useState } from 'react'

import type { CommandTransport } from '@/features/_shared'

import { fetchDrawingThumbnail } from './drawing-thumbnail-read'

export type DrawingThumbnailState =
  | { status: 'loading'; url: null }
  | { status: 'shown'; url: string }
  | { status: 'none'; url: null }

const NONE: DrawingThumbnailState = { status: 'none', url: null }
const LOADING: DrawingThumbnailState = { status: 'loading', url: null }

/** One read of one file version: the first is round 0, each re-read the next round. */
interface ReadRound {
  id: string
  round: number
}

interface Answer extends ReadRound {
  value: DrawingThumbnailState
}

export interface DrawingThumbnailOptions {
  /**
   * The drawing's processing status from the side card's status poll (`project-artifact-status`, R166). Turning
   * `ready` is the cue to read again while no picture is shown: a new upload or a Retry queues processing and the
   * picture follows in seconds. The hook adds no poll of its own.
   */
  processingStatus?: string | null
  transport?: CommandTransport
}

/**
 * A drawing's page picture for the side card preview (cad-lab-port-v2 4.14b, 58.15 A), the twin of
 * `useCadBundleThumbnail`: read once per mount (and again for another file version), never queuing processing. `none`
 * is the plain ground's cue: no picture yet, no picture, or a read that failed. `onImageError` turns a link that
 * stopped working (the links are short-lived) into `none` too. Unlike the bundle thumbnail, the status poll's turn to
 * `ready` reads again when no picture is shown; a read still in flight then is checked again once it answers, so an
 * answer made before the processing finished never keeps the picture away. A late answer for another file version, or
 * after unmount, is dropped.
 */
export function useDrawingThumbnail(
  fileVersionId: string | null | undefined,
  { processingStatus = null, transport }: DrawingThumbnailOptions = {},
): DrawingThumbnailState & { onImageError: () => void } {
  const id = fileVersionId || null
  const [reread, setReread] = useState<ReadRound | null>(null)
  const [answer, setAnswer] = useState<Answer | null>(null)
  const [cue, setCue] = useState<{ id: string | null; status: string | null }>({ id, status: processingStatus })
  const [recheck, setRecheck] = useState<ReadRound | null>(null)

  const round = id && reread?.id === id ? reread.round : 0
  const answered = id && answer?.id === id ? answer : null
  // While a re-read is in flight the last answer stays (it had no picture, so the plain ground stays too).
  const value: DrawingThumbnailState = !id ? NONE : answered ? answered.value : LOADING
  const inFlight = Boolean(id) && (!answered || answered.round !== round)

  // The status poll turned this drawing ready (a change seen while the same file version shows).
  if (cue.id !== id || cue.status !== processingStatus) {
    setCue({ id, status: processingStatus })
    if (id && cue.id === id && processingStatus === 'ready' && cue.status !== 'ready' && value.status !== 'shown') {
      if (inFlight) setRecheck({ id, round })
      else setReread({ id, round: round + 1 })
    }
  }
  // A ready cue that came while a read was in flight: that read may predate the picture, so read once more.
  if (id && recheck?.id === id && recheck.round === round && !inFlight) {
    setRecheck(null)
    if (value.status !== 'shown') setReread({ id, round: round + 1 })
  }

  useEffect(() => {
    if (!id) return undefined
    const controller = new AbortController()
    fetchDrawingThumbnail(id, controller.signal, transport).then(
      (thumbnail) => {
        if (controller.signal.aborted) return
        setAnswer({
          id,
          round,
          value: thumbnail.kind === 'thumbnail' ? { status: 'shown', url: thumbnail.url } : NONE,
        })
      },
      () => {
        if (!controller.signal.aborted) setAnswer({ id, round, value: NONE })
      },
    )
    return () => controller.abort()
  }, [id, round, transport])

  const onImageError = useCallback(() => {
    setAnswer((current) => (current ? { ...current, value: NONE } : current))
  }, [])

  return { ...value, onImageError }
}
