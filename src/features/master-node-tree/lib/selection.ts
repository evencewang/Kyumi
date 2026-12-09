import type {
  MasterNodeTreeModel,
  MasterNodeTreeSelection,
} from '../types'

export function clearMasterNodeTreeSelection(): MasterNodeTreeSelection {
  return { partId: null, occurrencePath: null }
}

export function selectMasterNodeTreeDefinition(
  partId: string,
): MasterNodeTreeSelection {
  return { partId, occurrencePath: null }
}

export function selectMasterNodeTreeOccurrence(
  model: MasterNodeTreeModel,
  occurrencePath: string,
): MasterNodeTreeSelection | null {
  const occurrence = model.occurrences.find(
    (candidate) => candidate.occurrencePath === occurrencePath,
  )
  return occurrence
    ? { partId: occurrence.partId, occurrencePath }
    : null
}
