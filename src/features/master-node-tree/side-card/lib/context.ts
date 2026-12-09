import type {
  MasterNodeTreeFocusOrigin,
  MasterNodeTreeRevisionRoute,
  MasterNodeTreeSideCardContext,
  MasterNodeTreeSideCardLayer,
  MasterNodeTreeSideCardPreviewView,
  MasterNodeTreeSideCardRegion,
  MasterNodeTreeSideCardStructureIntent,
} from '../types'

export interface MasterNodeTreeRouteLocation {
  kind: string
  partId?: string
  nodeId?: string
  checkinId?: string
  selectedPartId?: string
  selectedOccurrence?: string
  occurrenceOrigin?: string
}

export interface MasterNodeTreeRouteContext {
  selection: {
    partId: string | null
    occurrencePath: string | null
  }
  revision: MasterNodeTreeRevisionRoute
}

export function openMasterNodeTreeDefinitionContext(input: {
  partId: string
  occurrencePath?: string | null
  focusOrigin?: MasterNodeTreeFocusOrigin | null
}): MasterNodeTreeSideCardContext {
  return {
    partId: input.partId,
    occurrencePath: input.occurrencePath ?? null,
    revision: { kind: 'current' },
    region: 'threads',
    occurrencePaths: [],
    layers: [],
    focusOrigin: input.focusOrigin ?? null,
  }
}

export function openMasterNodeTreeStructureContext(
  intent: MasterNodeTreeSideCardStructureIntent,
  focusOrigin?: MasterNodeTreeFocusOrigin | null,
): MasterNodeTreeSideCardContext {
  return {
    partId: intent.partId,
    occurrencePath: null,
    revision: { kind: 'current' },
    region: 'structure',
    occurrencePaths: [...intent.occurrencePaths],
    layers: [],
    focusOrigin: focusOrigin ?? null,
  }
}

export function selectMasterNodeTreeSideCardOccurrence(
  context: MasterNodeTreeSideCardContext,
  occurrencePath: string | null,
): MasterNodeTreeSideCardContext {
  return { ...context, occurrencePath, layers: [] }
}

export function selectMasterNodeTreeSideCardRevision(
  context: MasterNodeTreeSideCardContext,
  revision: MasterNodeTreeRevisionRoute,
): MasterNodeTreeSideCardContext {
  return { ...context, revision, layers: [] }
}

export function selectMasterNodeTreeSideCardRegion(
  context: MasterNodeTreeSideCardContext,
  region: MasterNodeTreeSideCardRegion,
): MasterNodeTreeSideCardContext {
  return { ...context, region, layers: [] }
}

/** The preview's pick (5.19): not a navigation, so the layers stay. A new part's context leaves it out: 3D. */
export function selectMasterNodeTreeSideCardPreviewView(
  context: MasterNodeTreeSideCardContext,
  previewView: MasterNodeTreeSideCardPreviewView,
): MasterNodeTreeSideCardContext {
  return { ...context, previewView }
}

export function pushMasterNodeTreeSideCardLayer(
  context: MasterNodeTreeSideCardContext,
  layer: MasterNodeTreeSideCardLayer,
): MasterNodeTreeSideCardContext {
  return { ...context, layers: [...context.layers, layer] }
}

export function dismissMasterNodeTreeSideCardLayer(
  context: MasterNodeTreeSideCardContext,
): {
  context: MasterNodeTreeSideCardContext
  focusOrigin: MasterNodeTreeFocusOrigin | null
} {
  const topLayer = context.layers.at(-1)
  if (!topLayer) return { context, focusOrigin: null }
  return {
    context: { ...context, layers: context.layers.slice(0, -1) },
    focusOrigin: topLayer.focusOrigin ?? null,
  }
}

export function masterNodeTreeRouteContextFromLocation(
  location: MasterNodeTreeRouteLocation,
): MasterNodeTreeRouteContext {
  if (location.kind === 'parts') {
    return {
      selection: {
        partId: location.selectedPartId ?? null,
        occurrencePath: location.selectedOccurrence ?? null,
      },
      revision: { kind: 'current' },
    }
  }

  const occurrencePath = location.occurrenceOrigin ?? null
  if (location.kind === 'part' && location.partId) {
    return {
      selection: { partId: location.partId, occurrencePath },
      revision: { kind: 'current' },
    }
  }
  if (location.kind === 'node' && location.partId && location.nodeId) {
    return {
      selection: { partId: location.partId, occurrencePath },
      revision: { kind: 'node', nodeId: location.nodeId },
    }
  }
  if ((location.kind === 'snapshot' || location.kind === 'file')
    && location.partId
    && location.nodeId
    && location.checkinId) {
    return {
      selection: { partId: location.partId, occurrencePath },
      revision: {
        kind: 'snapshot',
        nodeId: location.nodeId,
        checkinId: location.checkinId,
      },
    }
  }
  return {
    selection: { partId: null, occurrencePath: null },
    revision: { kind: 'current' },
  }
}
