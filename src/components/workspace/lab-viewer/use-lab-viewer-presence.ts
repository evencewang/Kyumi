// Live presence on the lab viewer (add-live-presence D12, task 6.4): the others' pointers on the file version shown,
// drawn by the viewer over the model (`commands.remotePointers.set`), and this tab's pointer from the viewer's `pointer`
// event, subscribed only while someone else shares the model, so a viewer alone on its file reads nothing. Kept hidden
// under 2D (4.6), neither. Outside a PresenceProvider (the lab test page) nothing happens.

import { useEffect } from 'react'
import type { Viewer } from '@kyumi-ai/cad-engine'

import { useModelPresence } from '@/features/presence'

export function useLabViewerPresence(viewer: Viewer | null, { fileVersionId, hidden }: { fileVersionId: string; hidden: boolean }) {
  const presence = useModelPresence({ fileVersionId, enabled: !hidden })
  const subscribePointers = presence?.subscribePointers
  useEffect(() => {
    if (!viewer || !subscribePointers) return
    const stop = subscribePointers((pointers) => viewer.commands.remotePointers.set(pointers))
    return () => {
      stop()
      viewer.commands.remotePointers.set([])
    }
  }, [subscribePointers, viewer])
  const pointerWanted = presence?.pointerWanted ?? false
  const onPointer = presence?.onPointer
  useEffect(() => {
    if (!viewer || !pointerWanted || !onPointer) return
    const stop = viewer.on('pointer', onPointer)
    return () => {
      stop()
      onPointer(null)
    }
  }, [onPointer, pointerWanted, viewer])
}
