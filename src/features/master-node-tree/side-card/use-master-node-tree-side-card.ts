import { useMemo } from 'react'

import {
  dismissMasterNodeTreeSideCardLayer,
  openMasterNodeTreeDefinitionContext,
  openMasterNodeTreeStructureContext,
  pushMasterNodeTreeSideCardLayer,
  selectMasterNodeTreeSideCardOccurrence,
  selectMasterNodeTreeSideCardPreviewView,
  selectMasterNodeTreeSideCardRegion,
  selectMasterNodeTreeSideCardRevision,
} from './lib/context'
import { buildMasterNodeTreeSideCardViewModel } from './lib/history'

import type {
  MasterNodeTreeFocusOrigin,
  MasterNodeTreePartAggregate,
  MasterNodeTreeResolvedRevision,
  MasterNodeTreeRevisionRecordInput,
  MasterNodeTreeRevisionRecordsStatus,
  MasterNodeTreeRevisionRoute,
  MasterNodeTreeSideCardContext,
  MasterNodeTreeSideCardLayer,
  MasterNodeTreeSideCardPreviewView,
  MasterNodeTreeSideCardRegion,
  MasterNodeTreeSideCardViewModel,
  MasterNodeTreeSideCardStructureIntent,
} from './types'
import type { MasterNodeTreeCollaborationReader } from './issue-collaboration'

export interface UseMasterNodeTreeSideCardOptions {
  context: MasterNodeTreeSideCardContext | null
  onContextChange: (context: MasterNodeTreeSideCardContext | null) => void
  part: MasterNodeTreePartAggregate | null
  resolvedRevision?: MasterNodeTreeResolvedRevision | null
  collaboration?: MasterNodeTreeCollaborationReader | null
  revisionRecords?: readonly MasterNodeTreeRevisionRecordInput[] | null
  revisionRecordsStatus?: MasterNodeTreeRevisionRecordsStatus
}

export interface MasterNodeTreeSideCardActions {
  openDefinition: (input: {
    partId: string
    occurrencePath?: string | null
    focusOrigin?: MasterNodeTreeFocusOrigin | null
  }) => void
  openStructureIntent: (
    intent: MasterNodeTreeSideCardStructureIntent,
    focusOrigin?: MasterNodeTreeFocusOrigin | null,
  ) => void
  selectOccurrence: (occurrencePath: string | null) => void
  selectRevision: (revision: MasterNodeTreeRevisionRoute) => void
  selectRegion: (region: MasterNodeTreeSideCardRegion) => void
  selectPreviewView: (previewView: MasterNodeTreeSideCardPreviewView) => void
  openLayer: (layer: MasterNodeTreeSideCardLayer) => void
  closeLayer: () => void
  dismissTopLayer: () => void
  dismiss: () => void
  clear: () => void
  close: () => void
}

export interface MasterNodeTreeSideCardController {
  context: MasterNodeTreeSideCardContext | null
  viewModel: MasterNodeTreeSideCardViewModel
  actions: MasterNodeTreeSideCardActions
}

export function useMasterNodeTreeSideCard({
  context,
  onContextChange,
  part,
  resolvedRevision,
  collaboration,
  revisionRecords,
  revisionRecordsStatus,
}: UseMasterNodeTreeSideCardOptions): MasterNodeTreeSideCardController {
  const viewModel = useMemo(() => buildMasterNodeTreeSideCardViewModel({
    context,
    part,
    resolvedRevision,
    collaboration,
    revisionRecords,
    revisionRecordsStatus,
  }), [collaboration, context, part, resolvedRevision, revisionRecords, revisionRecordsStatus])

  const close = () => {
    const focusOrigin = context?.focusOrigin ?? null
    onContextChange(null)
    focusOrigin?.focus()
  }

  const dismissTopLayer = () => {
    if (!context || context.layers.length === 0) return
    const dismissed = dismissMasterNodeTreeSideCardLayer(context)
    onContextChange(dismissed.context)
    queueMicrotask(() => {
      dismissed.focusOrigin?.focus()
    })
  }

  const actions: MasterNodeTreeSideCardActions = {
    openDefinition: (input) => {
      onContextChange(openMasterNodeTreeDefinitionContext(input))
    },
    openStructureIntent: (intent, focusOrigin) => {
      onContextChange(openMasterNodeTreeStructureContext(intent, focusOrigin))
    },
    selectOccurrence: (occurrencePath) => {
      if (context) {
        onContextChange(selectMasterNodeTreeSideCardOccurrence(context, occurrencePath))
      }
    },
    selectRevision: (revision) => {
      if (context) {
        onContextChange(selectMasterNodeTreeSideCardRevision(context, revision))
      }
    },
    selectRegion: (region) => {
      if (context) onContextChange(selectMasterNodeTreeSideCardRegion(context, region))
    },
    selectPreviewView: (previewView) => {
      if (context) onContextChange(selectMasterNodeTreeSideCardPreviewView(context, previewView))
    },
    openLayer: (layer) => {
      if (context) onContextChange(pushMasterNodeTreeSideCardLayer(context, layer))
    },
    closeLayer: dismissTopLayer,
    dismissTopLayer,
    dismiss: () => {
      if (context?.layers.length) dismissTopLayer()
      else close()
    },
    clear: close,
    close,
  }

  return { context, viewModel, actions }
}
