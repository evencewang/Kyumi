import type { PartMenuGates } from './part-menu-items'
import { parseOccurrencePath } from './occurrences'
import {
  manualReuseDestinationCandidatesByDefinitionId,
  manualReuseDestinations,
} from './manual-reuse-destination-eligibility'
import type { PartTreeRowModel } from './tree-rows'
import type { ProductStructureRead } from '../part-runtime-client'
import type { ManualPartReuseAddContext } from '../use-manual-part-reuse'

export interface ManualReuseWorkspacePermissions {
  canCreate: boolean
  createReason?: string
  canPlace: boolean
  placeReason?: string
  canEditMembers: boolean
  editMembersReason?: string
  canUploadFiles: boolean
  uploadFilesReason?: string
  canMove: boolean
  moveReason?: string
  canRemove: boolean
  removeReason?: string
}

export function manualReuseContextForRow(
  row: PartTreeRowModel | null,
  rootPartId: string | undefined,
): ManualPartReuseAddContext {
  const defaultParentPartId = row?.node.kind === 'assembly'
    ? row.node.id
    : row?.node.parentPartId ?? rootPartId
  const occurrenceContext = row
    ? parseOccurrencePath(row.rowKey) ?? undefined
    : undefined
  // With no row selected the master is only the fallback, so the create
  // window's parent starts empty (R338).
  return row
    ? { defaultParentPartId, occurrenceContext }
    : { defaultParentPartId, occurrenceContext, parentIsFallback: true }
}

export function manualReuseWorkspaceProjection({
  productStructure,
  treeStatus,
  permissions,
}: {
  productStructure: ProductStructureRead | null
  treeStatus: 'pending' | 'success' | 'error'
  permissions: ManualReuseWorkspacePermissions
}) {
  const destinations = manualReuseDestinations(productStructure?.definitions ?? [])
  const destinationCandidatesByDefinitionId = productStructure
    ? manualReuseDestinationCandidatesByDefinitionId({
        rootPartId: productStructure.rootPartId,
        definitions: productStructure.definitions,
        usages: productStructure.usages,
      })
    : {}
  const reusableDefinitionCount = productStructure?.definitions.filter((definition) => (
    !definition.archived && !definition.archiveBlockerCodes.includes('product_root')
  )).length ?? 0
  const addDisabledReason = treeStatus === 'error'
      ? 'Couldn’t read the structure. Refresh and try again.'
      : treeStatus !== 'success' || !productStructure
        ? 'Loading the structure…'
        : !permissions.canPlace
          ? permissions.placeReason ?? 'You do not have permission to place Parts.'
          : !permissions.canCreate && reusableDefinitionCount === 0
            ? 'You cannot create a Part, and no existing Part is available to use.'
            : undefined
  const createFromFilesDisabledReason = treeStatus === 'error'
      ? 'Couldn’t read the structure. Refresh and try again.'
      : treeStatus !== 'success' || !productStructure
        ? 'Loading the structure…'
        : !permissions.canCreate
          ? permissions.createReason ?? 'You do not have permission to create Parts.'
          : !permissions.canPlace
            ? permissions.placeReason ?? 'You do not have permission to place Parts.'
            : !permissions.canEditMembers
              ? permissions.editMembersReason ?? 'You do not have permission to add files to this Part.'
              : undefined
  const gate = (allowed: boolean, reason?: string) => ({
    can: allowed,
    reason,
  })
  const menuGates: NonNullable<PartMenuGates['manualReuse']> = {
    addPart: { can: addDisabledReason === undefined, reason: addDisabledReason },
    place: gate(permissions.canPlace, permissions.placeReason),
    move: gate(permissions.canMove, permissions.moveReason),
    remove: gate(permissions.canRemove, permissions.removeReason),
  }

  return {
    destinations,
    destinationCandidatesByDefinitionId,
    addDisabledReason,
    createFromFilesDisabledReason,
    menuGates,
  }
}
