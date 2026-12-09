import type {
  MasterNodeTreeViewerOrigin,
  MasterNodeTreeViewerTakeover,
} from '../types'

export function createMasterNodeTreeViewerTakeover(
  takeover: MasterNodeTreeViewerTakeover,
): MasterNodeTreeViewerTakeover {
  return takeover
}

export function restoreMasterNodeTreeViewerTakeover(
  takeover: MasterNodeTreeViewerTakeover,
): MasterNodeTreeViewerOrigin {
  return takeover.origin
}
