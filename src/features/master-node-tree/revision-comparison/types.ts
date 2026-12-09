import type { MasterNodeTreeCheckinFile } from '../side-card'

export interface MasterNodeTreeComparisonRevision {
  partId: string
  nodeId: string
  checkinId: string
  files: readonly MasterNodeTreeCheckinFile[]
}

export interface MasterNodeTreeComparisonCandidate {
  label: string
  state: string
  archived: boolean
  isCurrent: boolean
  revision: MasterNodeTreeComparisonRevision
}

export interface MasterNodeTreeComparisonSelection {
  partId: string | null
  revisions: readonly MasterNodeTreeComparisonRevision[]
}

export interface MasterNodeTreeComparisonSelectionResult {
  selection: MasterNodeTreeComparisonSelection
  notice: string | null
}

export interface MasterNodeTreeComparisonFileOption {
  fileId: string
  fileName: string
}

export type MasterNodeTreeComparisonResolution =
  | {
      status: 'ready'
      fileId: string
      fileName: string
      oldRevision: MasterNodeTreeComparisonRevision
      newRevision: MasterNodeTreeComparisonRevision
      oldFile: MasterNodeTreeCheckinFile
      newFile: MasterNodeTreeCheckinFile
    }
  | {
      status: 'needs-file-selection'
      reason: string
      options: readonly MasterNodeTreeComparisonFileOption[]
    }
  | {
      status: 'unavailable'
      reason: string
    }

export interface MasterNodeTreeHistoryComparisonInteraction {
  active: boolean
  candidates: readonly MasterNodeTreeComparisonCandidate[]
  selection: MasterNodeTreeComparisonSelection
  resolution: MasterNodeTreeComparisonResolution | null
  selectedFileId: string | null
  notice: string | null
  openDisabledReason: string | null
  onEnter: () => void
  onCancel: () => void
  onToggle: (revision: MasterNodeTreeComparisonRevision) => void
  onFileSelect: (fileId: string | null) => void
  onOpen: () => void
}
