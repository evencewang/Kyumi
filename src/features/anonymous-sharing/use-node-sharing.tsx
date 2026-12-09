import { useCallback, useState } from 'react'
import { NodeShareSheet } from './NodeShareSheet'
import type { ShareTarget } from './share-types'

export function useNodeSharing(projectId: string) {
  const [target, setTarget] = useState<ShareTarget | null>(null)
  const open = useCallback((next: ShareTarget) => setTarget(next), [])
  return { open, surface: target ? <NodeShareSheet key={JSON.stringify([projectId, target.partId, target.releaseNodeId, target.draftId, target.occurrencePath, target.structureMode, target.contextRootPartId, target.contextReleaseNodeId])} projectId={projectId} target={target} onClose={() => setTarget(null)} /> : null }
}
