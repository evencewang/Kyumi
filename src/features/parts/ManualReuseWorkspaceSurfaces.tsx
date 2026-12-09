import { FindAnotherUseDialog } from './FindAnotherUseDialog'
import { ManualPartReuseDialog } from './ManualPartReuseDialog'
import { PartCatalogDialog } from './PartCatalogDialog'
import { PlacementLifecycleDialog } from './PlacementLifecycleDialog'
import { UseRevisionDialog } from './UseRevisionDialog'
import type { ManualReuseWorkspaceController } from './use-manual-reuse-workspace-controller'
import type { PartMembershipCandidate } from './types'

/** Dialog composition for the Parts-owned manual-reuse controller. */
export function ManualReuseWorkspaceSurfaces({
  controller,
  files,
}: {
  controller: ManualReuseWorkspaceController
  files: readonly PartMembershipCandidate[]
}) {
  const structure = controller.productStructure
  const projectId = controller.projectId
  if (!structure || !projectId) return null

  const { permissions, tool } = controller
  return (
    <>
      <ManualPartReuseDialog
        projectId={projectId}
        rootPartId={structure.rootPartId}
        tool={tool}
        definitions={structure.definitions}
        usages={structure.usages}
        revisions={structure.revisions}
        destinations={controller.destinations}
        files={files}
        canCreate={permissions.canCreate}
        createDisabledReason={permissions.createReason}
        canPlace={permissions.canPlace}
        placeDisabledReason={permissions.placeReason}
        canUploadFiles={permissions.canUploadFiles}
        uploadDisabledReason={permissions.uploadFilesReason}
        onCancelFlow={controller.cancelActiveFlow}
        onNodeCreated={controller.focusCreatedNode}
      />
      <PartCatalogDialog
        open={controller.catalogOpen}
        focusPartId={controller.catalogFocusPartId}
        focusRequestKey={controller.catalogFocusRequestKey}
        searchFocusRequestKey={controller.catalogSearchFocusRequestKey}
        definitions={structure.definitions}
        canPlace={permissions.canPlace}
        placeDisabledReason={permissions.placeReason}
        onOpenChange={(open) => {
          if (!open) controller.closeCatalog()
        }}
      />
      <FindAnotherUseDialog
        open={controller.findAnotherUse !== null && !tool.operationSummary}
        partName={controller.findAnotherUse?.partName ?? 'this Part'}
        options={controller.findAnotherUse?.options ?? []}
        onChoose={controller.chooseAnotherUse}
        onOpenChange={(open) => {
          if (!open) controller.closeFindAnotherUse()
        }}
      />
      {controller.useRevisionRequest ? (
        <UseRevisionDialog
          key={controller.useRevisionRequest.usageId}
          onClose={controller.closeUseRevision}
          request={controller.useRevisionRequest}
          tool={tool}
        />
      ) : null}
      <PlacementLifecycleDialog
        request={controller.lifecycleRequest}
        tool={tool}
        onClose={controller.closeLifecycle}
        onRemoveCompleted={controller.reportPlacementRemoved}
      />
    </>
  )
}
