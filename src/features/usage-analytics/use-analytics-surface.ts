import { useEffect, useRef } from 'react'

import { track, type AnalyticsSurface } from '@/lib/analytics'

import { setActiveTimeSurface } from './active-time-tracking'

export interface OpenedFile {
  projectId: string
  fileVersionId: string
  view: '2d' | '3d'
}

/** The page's surface for active time (back to `other` when the page goes), and `file_opened`
 * each time a viewer shows a file version and view different from what was on screen just before;
 * leaving the viewer (`opened` null) counts as a change. */
export function useAnalyticsSurface(surface: AnalyticsSurface, opened: OpenedFile | null = null): void {
  useEffect(() => {
    setActiveTimeSurface(surface)
  }, [surface])
  useEffect(() => () => setActiveTimeSurface('other'), [])

  const shown = useRef<string | null>(null)
  const key = opened ? `${opened.view}|${opened.fileVersionId}` : null
  useEffect(() => {
    if (key !== null && key !== shown.current && opened) {
      track('file_opened', {
        project_id: opened.projectId,
        file_version_id: opened.fileVersionId,
        view: opened.view,
      })
    }
    shown.current = key
    // `opened` is read for its fields only when `key` changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
}
