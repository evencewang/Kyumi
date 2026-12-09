import type {
  MasterNodeTreeCard,
  MasterNodeTreeDefinition,
  MasterNodeTreeNodeKind,
  MasterNodeTreeOccurrence,
  MasterNodeTreeSelection,
} from '../types'

export interface MasterNodeTreeRailRow {
  accessibleLabel: string
  containsSelectedDescendant: boolean
  definition: MasterNodeTreeDefinition
  expanded: boolean
  nodeKind: MasterNodeTreeNodeKind
  hasChildren: boolean
  level: number
  occurrence: MasterNodeTreeOccurrence
  reuseCount: number
  reuseIndex: number
  /** The revision this place shows: its pin's, or the node's latest (R249, R251). */
  revisionNumber: number | null
  selected: boolean
}

/** One row of the head's focus menu: a sub-assembly occurrence (3c-B, 4c-A). */
export interface MasterNodeTreeSubAssembly {
  accessibleLabel: string
  /** "<parent's name> · n of m" for a part used more than once, else null. */
  detail: string | null
  name: string
  occurrencePath: string
  partId: string
}

/** The rail's scope: the occurrence the rail and the stage are focused on. */
export interface MasterNodeTreeScope {
  name: string
  occurrencePath: string
  partId: string
}

/** The run of the matched field the result row wraps in `<mark>` (4b-B). */
export interface MasterNodeTreeSearchMatch {
  field: 'name' | 'partNumber'
  start: number
  end: number
}

export interface MasterNodeTreeSearchResult {
  accessibleLabel: string
  card: MasterNodeTreeCard
  match: MasterNodeTreeSearchMatch | null
  occurrence: MasterNodeTreeOccurrence | null
  reuseCount: number
  reuseIndex: number
}

export interface MasterNodeTreeBreadcrumbItem {
  current: boolean
  key: string
  label: string
  revisionNumber: number | null
  selection: MasterNodeTreeSelection
}

export interface MasterNodeTreeBreadcrumbModel {
  hidden: readonly MasterNodeTreeBreadcrumbItem[]
  visible: readonly MasterNodeTreeBreadcrumbItem[]
}
