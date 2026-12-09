import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

import {
  masterNodeTreeCanvasCards,
  masterNodeTreeCardKey,
  masterNodeTreeOccurrenceCardKey,
} from '../lib/canvas-cards'
import { listNodeKey } from '../lib/layout'
import { assemblyRanks, withChildOrder } from '../lib/child-order'
import { buildMasterNodeTreeModel } from '../lib/model'
import {
  masterNodeTreeOccurrenceAnchor,
  resolveMasterNodeTreeOccurrenceAnchor,
  type MasterNodeTreeOccurrenceAnchor,
} from '../lib/snapshot-projection'
import {
  createMasterNodeTreePresentationState,
  loadMasterNodeTreePresentationState,
  saveMasterNodeTreePresentationState,
} from '../lib/presentation-state'
import { appToast } from '@/features/cad-viewer-toasts'

import {
  collapseMasterNodeTreePart,
  createMasterNodeTreeProjectionState,
  expandMasterNodeTreeList,
  expandMasterNodeTreePart,
  keepMasterNodeTreeExtraChildrenOnPath,
  masterNodeTreePathLinks,
  openMasterNodeTreePath,
  revealMasterNodeTreeOccurrence,
  projectMasterNodeTree,
  scopeMasterNodeTree,
  selectMasterNodeTreeChild,
} from '../lib/projection'
import {
  selectMasterNodeTreeDefinition,
  selectMasterNodeTreeOccurrence,
} from '../lib/selection'
import {
  buildMasterNodeTreeBreadcrumb,
  buildMasterNodeTreeRailRows,
  buildMasterNodeTreeSearchResults,
  buildMasterNodeTreeSubAssemblies,
  masterNodeTreeOccurrenceChain,
} from './lib/view-model'
import { resolveMasterNodeTreeOccurrenceRoute } from './lib/occurrence-route'
import { restoreMasterNodeTreeCanvas } from './lib/canvas-return'
import {
  CHILD_LIMIT,
  initialProjectionState,
  initialRailExpansion,
  masterNodeTreeNearestDrawnPlace,
  masterNodeTreeSelectedCardKey,
  masterNodeTreeStagePlace,
  MNT_NARROW_QUERY,
  ROOT_OCCURRENCE_PATH,
  SIDE_CARD_OVERLAY_WIDTH,
  useMediaQuery,
} from './browse-controller-support'
import type {
  MasterNodeTreeBrowseActions,
  MasterNodeTreeBrowseController,
  MasterNodeTreeChildOrderView,
  RailMovement,
  UseMasterNodeTreeBrowseOptions,
} from './browse-controller.types'
import type { MasterNodeTreeRootRevisionView } from '../MasterNodeTreeBrowseSurface.types'
import type {
  MasterNodeTreeCameraTarget,
  MasterNodeTreeCanvasReturn,
  MasterNodeTreeModel,
  MasterNodeTreePoint,
  MasterNodeTreeProjectionState,
} from '../types'
import type {
  MasterNodeTreeRailRow,
  MasterNodeTreeSearchResult,
} from './types'
import { useMasterNodeTreeCanvasPresentation } from './use-master-node-tree-canvas-presentation'

export type {
  MasterNodeTreeBrowseActions,
  MasterNodeTreeBrowseController,
  UseMasterNodeTreeBrowseOptions,
} from './browse-controller.types'

/** How long the camera rests before it is written for the next return. */
const CAMERA_SAVE_DELAY_MS = 250

/**
 * A focused path (01g): the place by its anchor, so the path is rebuilt on
 * every model change (keys move on Revise, Use revision, Move and live
 * refetches); the view from before the first focus, which leaving brings back
 * and which the 01f restore keeps saving meanwhile; each path parent's
 * children when focus began, so a component added since shows as an extra
 * card; and the children the visit's ticks added.
 */
interface FocusState {
  anchor: MasterNodeTreeOccurrenceAnchor
  partId: string
  /** The focused place's own use: a Move re-parents it and keeps it, so focus follows it. */
  usageId: string | null
  before: {
    projectionState: MasterNodeTreeProjectionState
    expandedOccurrencePaths: readonly string[]
    manualOffsets: Readonly<Record<string, MasterNodeTreePoint>>
    camera: MasterNodeTreeCameraTarget
  }
  knownChildren: Readonly<Record<string, readonly string[]>>
  extras: Readonly<Record<string, readonly string[]>>
}

function childKeysOf(model: MasterNodeTreeModel, parentKey: string): string[] {
  return model.edges.filter((edge) => edge.parentPartId === parentKey).map((edge) => edge.childPartId)
}

export function useMasterNodeTreeBrowse({
  childLimit = CHILD_LIMIT,
  childOrders,
  onChildOrderChange,
  definitionSelectionPartId,
  projectName,
  structure,
  selection: requestedSelection,
  onSelectionChange,
  presentation,
  revisionViewReady = true,
  stagePicksPlaces = true,
  revisionInspected = false,
  viewerReturnPartId = null,
  onRevisionScopeChange,
}: UseMasterNodeTreeBrowseOptions): MasterNodeTreeBrowseController {
  // One shared child order everywhere (01f-order, 3A): the model is built
  // from the structure with each ordered parent's usages ranked in it, so the
  // rail, the canvas, the list node and the default first N follow it. The
  // structure itself (anchors, structure actions) keeps its assembly order.
  const orderedStructure = useMemo(
    () => withChildOrder(structure, childOrders),
    [childOrders, structure],
  )
  const model = useMemo(() => buildMasterNodeTreeModel(orderedStructure), [orderedStructure])
  const requestedOccurrencePath = requestedSelection.occurrencePath
  const requestedPartId = requestedSelection.partId
  const durableDefinitionSelectionPartId = requestedSelection.definitionSelectionIntent
    ? requestedPartId
    : null
  // A way back from a part's viewer whose place moved or went (01f, Jimmy
  // 1A): the part's first place is selected with no recovery. The address it
  // came back to keeps that fallback until it is rewritten, also after the
  // way back is consumed.
  const [returnedAddress, setReturnedAddress] = useState<{
    partId: string
    occurrencePath: string
  } | null>(null)
  const returnedAddressHeld = returnedAddress !== null
    && returnedAddress.partId === requestedPartId
    && returnedAddress.occurrencePath === requestedOccurrencePath
  if (viewerReturnPartId && viewerReturnPartId === requestedPartId
    && requestedOccurrencePath && !returnedAddressHeld) {
    setReturnedAddress({ partId: requestedPartId, occurrencePath: requestedOccurrencePath })
  } else if (returnedAddress && !returnedAddressHeld) {
    setReturnedAddress(null)
  }
  const fallBackToFirstPlace = returnedAddressHeld || (
    viewerReturnPartId !== null && viewerReturnPartId === requestedPartId
  )
  const occurrenceRoute = useMemo(() => resolveMasterNodeTreeOccurrenceRoute({
    definitionSelectionPartId: definitionSelectionPartId
      ?? durableDefinitionSelectionPartId,
    fallBackToFirstPlace,
    model,
    requestedSelection: {
      partId: requestedPartId,
      occurrencePath: requestedOccurrencePath,
    },
  }), [
    definitionSelectionPartId,
    durableDefinitionSelectionPartId,
    fallBackToFirstPlace,
    model,
    requestedOccurrencePath,
    requestedPartId,
  ])
  const selection = occurrenceRoute.selection
  const additiveOccurrencePath = occurrenceRoute.status === 'ready'
    ? occurrenceRoute.additiveOccurrencePath
    : null
  const upgradeOccurrenceRoute = useEffectEvent(onSelectionChange)
  // A pending asynchronous route must emit its unique additive address once,
  // even when the Workspace supplies a new callback before acknowledging it.
  const pendingAdditiveSelectionRef = useRef<{ partId: string; occurrencePath: string } | null>(null)
  useEffect(() => {
    // The unique place of a part-only address, or the first place a way back
    // falls back to (01f): either is written to the address once.
    if (!revisionViewReady || !additiveOccurrencePath || !requestedPartId
      || additiveOccurrencePath === requestedOccurrencePath) {
      pendingAdditiveSelectionRef.current = null
      return
    }
    const pending = pendingAdditiveSelectionRef.current
    if (
      pending?.partId === requestedPartId
      && pending.occurrencePath === additiveOccurrencePath
    ) {
      return
    }
    pendingAdditiveSelectionRef.current = {
      partId: requestedPartId,
      occurrencePath: additiveOccurrencePath,
    }
    upgradeOccurrenceRoute({
      partId: requestedPartId,
      occurrencePath: additiveOccurrencePath,
    })
  }, [additiveOccurrencePath, requestedOccurrencePath, requestedPartId, revisionViewReady])
  const presentationContext = useMemo(() => ({
    structureVersion: model.structureVersion,
    validPartIds: masterNodeTreeCanvasCards(model).map(masterNodeTreeCardKey),
    validOccurrencePaths: model.occurrences.map(
      ({ occurrencePath }) => occurrencePath,
    ),
  }), [model])
  const presentationProjectId = presentation?.projectId
  const presentationUserId = presentation?.userId
  const presentationStorage = presentation?.storage
    ?? (typeof window === 'undefined' ? null : window.localStorage)
  const storedPresentation = useMemo(() => (
    presentationStorage && presentationProjectId && presentationUserId
      ? loadMasterNodeTreePresentationState(
        presentationStorage,
        presentationUserId,
        presentationProjectId,
        presentationContext,
      )
      : createMasterNodeTreePresentationState(model.structureVersion)
  ), [
    model.structureVersion,
    presentationProjectId,
    presentationUserId,
    presentationContext,
    presentationStorage,
  ])
  const [projectionState, setProjectionState] = useState(
    () => {
      // What was open comes back on return (01f); a selection in the URL
      // then opens its path on top of it.
      const initial = {
        ...initialProjectionState(model, { partId: null, occurrencePath: null }),
        expandedPartIds: storedPresentation.expandedPartIds,
        collapsedPartIds: storedPresentation.collapsedPartIds ?? [],
        expandedListPartIds: storedPresentation.expandedListPartIds,
        chosenChildPartIdsByParent: storedPresentation.chosenChildPartIdsByParent,
      }
      return selection.occurrencePath
        ? openMasterNodeTreePath(model, initial, selection.occurrencePath, { childLimit })
        : initial
    },
  )
  const [expandedOccurrencePaths, setExpandedOccurrencePaths] = useState<readonly string[]>(
    () => storedPresentation.expandedOccurrencePaths.length > 0
      ? [...new Set([
        ...storedPresentation.expandedOccurrencePaths,
        ...(selection.occurrencePath ? initialRailExpansion(model, selection) : []),
      ])]
      : initialRailExpansion(model, selection),
  )
  const selectionOccurrencePath = selection.occurrencePath
  const [railFocusState, setRailFocusState] = useState(() => ({
    focusedOccurrencePath: selectionOccurrencePath ?? ROOT_OCCURRENCE_PATH,
    selectionOccurrencePath,
  }))
  const focusedOccurrencePath = railFocusState.selectionOccurrencePath
    === selectionOccurrencePath
    ? railFocusState.focusedOccurrencePath
    : selectionOccurrencePath ?? ROOT_OCCURRENCE_PATH
  if (railFocusState.selectionOccurrencePath !== selectionOccurrencePath) {
    setRailFocusState({
      focusedOccurrencePath: selectionOccurrencePath ?? ROOT_OCCURRENCE_PATH,
      selectionOccurrencePath,
    })
  }
  const setFocusedOccurrencePath = useCallback((occurrencePath: string) => {
    setRailFocusState({
      focusedOccurrencePath: occurrencePath,
      selectionOccurrencePath,
    })
  }, [selectionOccurrencePath])
  const [searchQuery, setSearchQuery] = useState('')
  // The rail's focus, per visit and never stored (owner, 10 Sep): the rail
  // reads one occurrence's subtree and the stage that occurrence's part.
  const [scopeAnchor, setScopeAnchor] = useState<MasterNodeTreeOccurrenceAnchor | null>(null)
  const scopeOccurrencePath = useMemo(() => (
    resolveMasterNodeTreeOccurrenceAnchor(structure, scopeAnchor)
  ), [scopeAnchor, structure])
  const setScopeOccurrencePath = useCallback((occurrencePath: string | null) => {
    setScopeAnchor(masterNodeTreeOccurrenceAnchor(structure, occurrencePath))
  }, [structure])
  const scopeOccurrence = useMemo(() => (
    scopeOccurrencePath
      ? model.occurrences.find(
        (occurrence) => occurrence.occurrencePath === scopeOccurrencePath,
      ) ?? null
      : null
  ), [model.occurrences, scopeOccurrencePath])
  const scopePartId = scopeOccurrence?.partId ?? null
  const clearMissingScopeSelection = useEffectEvent(onSelectionChange)
  useEffect(() => {
    if (!revisionViewReady || !scopeAnchor || scopeOccurrencePath) return
    if (selection.partId === model.rootPartId && !selection.occurrencePath) return
    clearMissingScopeSelection({
      partId: model.rootPartId,
      occurrencePath: null,
      definitionSelectionIntent: true,
    })
  }, [
    model.rootPartId,
    revisionViewReady,
    scopeAnchor,
    scopeOccurrencePath,
    selection.occurrencePath,
    selection.partId,
  ])
  const [focus, setFocus] = useState<FocusState | null>(null)
  const focusOccurrencePath = useMemo(() => (
    focus ? resolveMasterNodeTreeOccurrenceAnchor(structure, focus.anchor) : null
  ), [focus, structure])
  const focusLinks = useMemo(() => (
    focusOccurrencePath ? masterNodeTreePathLinks(model, focusOccurrencePath) ?? [] : []
  ), [focusOccurrencePath, model])
  // The places the focused path draws, the master down to the focused one.
  const focusPathOccurrencePaths = useMemo(() => new Set(focusOccurrencePath
    ? masterNodeTreeOccurrenceChain(model, focusOccurrencePath).map((occurrence) => occurrence.occurrencePath)
    : []), [focusOccurrencePath, model])
  // Each path parent draws the child on the way, what the visit ticked, and a
  // component added since the focus began (01g).
  const focusChain = useMemo(() => {
    if (!focus || !focusOccurrencePath) return null
    const chain: Record<string, readonly string[]> = {}
    for (const { parentPartId, childPartId } of focusLinks) {
      const known = focus.knownChildren[parentPartId]
      const added = known ? childKeysOf(model, parentPartId).filter((key) => !known.includes(key)) : []
      chain[parentPartId] = [...new Set([childPartId, ...(focus.extras[parentPartId] ?? []), ...added])]
    }
    return chain
  }, [focus, focusLinks, focusOccurrencePath, model])
  const [structureDrawerOpen, setStructureDrawerOpen] = useState(false)
  const isNarrow = useMediaQuery(MNT_NARROW_QUERY)
  const [disclosureSelection, setDisclosureSelection] = useState(selection)
  if (disclosureSelection.partId !== selection.partId
    || disclosureSelection.occurrencePath !== selection.occurrencePath) {
    setDisclosureSelection(selection)
    // A visit's extra children follow the selection (01f, Jimmy 3A): only the
    // ones on the new place's way down stay; clearing it drops them all.
    const followed = keepMasterNodeTreeExtraChildrenOnPath(
      model, projectionState, selection.occurrencePath,
    )
    if (selection.occurrencePath) {
      if (scopeOccurrencePath && !masterNodeTreeOccurrenceChain(
        model, selection.occurrencePath,
      ).some((occurrence) => occurrence.occurrencePath === scopeOccurrencePath)) {
        setScopeOccurrencePath(null)
      }
      setProjectionState(openMasterNodeTreePath(
        model, followed, selection.occurrencePath, { childLimit },
      ))
      if (selection.occurrencePath !== ROOT_OCCURRENCE_PATH) {
        setExpandedOccurrencePaths([...new Set([
          ...expandedOccurrencePaths,
          ...initialRailExpansion(model, selection),
        ])])
      }
    } else if (followed !== projectionState) {
      setProjectionState(followed)
    }
  }
  const baseProjectionState = projectionState
  const effectiveProjectionState = useMemo(() => {
    const projectionState = focusChain
      ? { ...baseProjectionState, chainChildPartIdsByParent: focusChain }
      : baseProjectionState.chainChildPartIdsByParent
        ? { ...baseProjectionState, chainChildPartIdsByParent: undefined }
        : baseProjectionState
    const selectedCard = selection.partId
      ? model.cards.find(
        ({ definition }) => definition.partId === selection.partId,
      )
      : undefined
    const selectedDefinitionRequiresScope = !selection.occurrencePath
      && selectedCard?.occurrences.length === 0
    if (selectedDefinitionRequiresScope) {
      return scopeMasterNodeTree(projectionState, selection.partId)
    }
    if (scopePartId) return scopeMasterNodeTree(projectionState, scopePartId)
    return projectionState.scopePartId
      ? scopeMasterNodeTree(projectionState, null)
      : projectionState
  }, [baseProjectionState, focusChain, model, scopePartId, selection])
  const effectiveExpandedOccurrencePaths = expandedOccurrencePaths

  const railRows = useMemo(() => buildMasterNodeTreeRailRows(
    model,
    new Set(effectiveExpandedOccurrencePaths),
    selection,
    scopeOccurrencePath,
  ), [effectiveExpandedOccurrencePaths, model, scopeOccurrencePath, selection])
  const subAssemblies = useMemo(
    () => buildMasterNodeTreeSubAssemblies(model),
    [model],
  )
  const projection = useMemo(() => projectMasterNodeTree(
    model,
    effectiveProjectionState,
    { childLimit },
  ), [childLimit, effectiveProjectionState, model])
  // The drawn card that holds the selection (01f): the outline and the
  // camera's follow go on it and on no other card.
  const selectedCardKey = useMemo(
    () => masterNodeTreeSelectedCardKey(model, projection, selection),
    [model, projection, selection],
  )
  // The canvas as it stands, for a viewer's way back (5.22): this visit's expansion, the rail's and its focus.
  // While a path is focused it carries the view from before the focus, and the
  // focus itself, which the way back takes up again (01g).
  const canvasReturn = useMemo<MasterNodeTreeCanvasReturn>(() => {
    const shown = focus ? focus.before.projectionState : projectionState
    return {
      expandedPartIds: shown.expandedPartIds,
      collapsedPartIds: shown.collapsedPartIds,
      expandedListPartIds: shown.expandedListPartIds,
      expandedOccurrencePaths: focus ? focus.before.expandedOccurrencePaths : expandedOccurrencePaths,
      scopeAnchor,
      selectionShown: selection.partId !== null && selectedCardKey !== null,
      ...(focus ? {
        focus: { anchor: focus.anchor, camera: focus.before.camera, manualOffsets: focus.before.manualOffsets },
      } : {}),
    }
  }, [expandedOccurrencePaths, focus, projectionState, scopeAnchor, selection.partId, selectedCardKey])
  const {
    actions: canvasActions,
    camera,
    layout,
    manualOffsets,
  } = useMasterNodeTreeCanvasPresentation({
    projection,
    rootPartId: model.rootPartId,
    expandedPartIds: effectiveProjectionState.expandedPartIds,
    initialPresentation: storedPresentation,
  })
  // The canvas follows a selection made off the stage (the rail, its search,
  // a deep link, a write, the side card's own doors): the card holding it is
  // brought into view, clear of the side card where it lies over the stage.
  // A card picked on the stage itself (or a branch closed there) leaves the
  // camera where the hand put it; no selection lets the request go. A rail
  // pick glides there in 160 ms (01f, G3B); every other follow is instant.
  const revealCard = canvasActions.revealCard
  const selectedOccurrencePath = selection.occurrencePath
  const stagePick = useRef<string | null>(null)
  const railPick = useRef<string | null>(null)
  useLayoutEffect(() => {
    const onStage = stagePick.current !== null && stagePick.current === selectedCardKey
    const glide = railPick.current !== null && railPick.current === selectedOccurrencePath
    stagePick.current = null
    railPick.current = null
    if (!selectedCardKey) revealCard(null)
    else if (!onStage) revealCard(selectedCardKey, isNarrow ? SIDE_CARD_OVERLAY_WIDTH : 0, { glide })
  }, [isNarrow, revealCard, selectedOccurrencePath, selectedCardKey])
  // A selection made on the stage opens the rail to its row and scrolls the
  // row in, but leaves the keyboard where it is (01f, 1B): the rail's focus
  // request skips the place a stage pick selected until the focus moves on.
  const [stageSelectionPath, setStageSelectionPath] = useState<string | null>(null)
  // An explicit "go to the tree" action (the side card's "Focus in graph")
  // counts as a pick made in the rail: the keyboard moves to its row.
  const [railFocusRequest, setRailFocusRequest] = useState<
    { rowKey: string; requestKey: number } | null
  >(null)
  const [pulse, setPulse] = useState<MasterNodeTreeBrowseController['pulse']>(null)
  const askPulse = useCallback((target: 'rail' | 'card', key: string) => {
    setPulse((current) => ({ target, key, requestKey: (current?.requestKey ?? 0) + 1 }))
  }, [])
  const focusRailRow = useCallback((occurrencePath: string) => {
    setRailFocusRequest((current) => ({
      rowKey: occurrencePath,
      requestKey: (current?.requestKey ?? 0) + 1,
    }))
  }, [])
  const railFocusOccurrencePath = stageSelectionPath !== null
    && stageSelectionPath === selectionOccurrencePath
    && focusedOccurrencePath === selectionOccurrencePath
    ? null
    : focusedOccurrencePath
  const stagePlaceFor = useCallback((cardKey: string) => masterNodeTreeStagePlace(
    model,
    projection,
    cardKey,
    { selectedOccurrencePath: selection.occurrencePath, scopeOccurrencePath },
  ), [model, projection, scopeOccurrencePath, selection.occurrencePath])
  // The place `selectOnStage` selects for a part's card, or null where the
  // pick stays a definition. The side card opens on the same place, so a
  // pinned place's card reads its pin from the first frame.
  const stagePickFor = useCallback((partId: string): string | null => {
    const place = stagePicksPlaces ? stagePlaceFor(partId) : null
    return place && selectMasterNodeTreeOccurrence(model, place) ? place : null
  }, [model, stagePicksPlaces, stagePlaceFor])
  const breadcrumb = useMemo(() => buildMasterNodeTreeBreadcrumb(
    model,
    projectName,
    selection,
    scopeOccurrencePath,
  ), [model, projectName, scopeOccurrencePath, selection])
  const scope = useMemo(() => {
    if (!scopeOccurrence) return null
    const name = model.cards.find(
      ({ definition }) => definition.partId === scopeOccurrence.partId,
    )?.definition.name
    if (!name) return null
    return {
      name,
      occurrencePath: scopeOccurrence.occurrencePath,
      partId: scopeOccurrence.partId,
    }
  }, [model.cards, scopeOccurrence])
  const searchResults = useMemo(
    () => buildMasterNodeTreeSearchResults(model, searchQuery),
    [model, searchQuery],
  )
  const definitionsByPartId = useMemo(() => Object.fromEntries(
    model.cards.map(({ definition }) => [definition.partId, definition]),
  ), [model.cards])
  const revisionView = useMemo(() => ({
    scope: scopePartId && scopeAnchor ? {
      partId: scopePartId,
      occurrenceAnchor: scopeAnchor,
    } : null,
    selection: selection.partId ? {
      partId: selection.partId,
      occurrenceAnchor: masterNodeTreeOccurrenceAnchor(
        structure,
        selection.occurrencePath,
      ),
    } : null,
  }), [scopeAnchor, scopePartId, selection.occurrencePath, selection.partId, structure])
  const reportRevisionScope = useEffectEvent((scope: MasterNodeTreeRootRevisionView['scope']) => {
    onRevisionScopeChange?.(scope)
  })
  useEffect(() => {
    reportRevisionScope?.(revisionView.scope)
  }, [revisionView.scope])
  // What was open, the choices, the hand moves and the camera are kept in
  // this browser for the next return (01f). The camera changes every frame of
  // a pan, so its own writes wait for it to settle; a pending one is flushed
  // when the stage goes away. A scoped view or a saved revision is per visit,
  // so its camera is not kept: the camera last saved outside them is written
  // again while the expansion and the offsets still save (01f review).
  const cameraRef = useRef(camera)
  const savedCameraRef = useRef(storedPresentation.camera)
  const pendingCameraSave = useRef<(() => void) | null>(null)
  const keepsCamera = !revisionInspected && effectiveProjectionState.scopePartId === null
  const savePresentation = useCallback((liveCamera: typeof camera) => {
    pendingCameraSave.current = null
    if (!presentationStorage || !presentationProjectId || !presentationUserId) {
      return
    }
    // While a path is focused the view from before it is what is kept (01g,
    // G2A): closing the tab mid-focus reopens the normal view, and the
    // focus's ticks and hand moves are never saved.
    const before = focus?.before ?? null
    const kept = before?.projectionState ?? projectionState
    const savedCamera = before ? before.camera : keepsCamera ? liveCamera : savedCameraRef.current
    try {
      saveMasterNodeTreePresentationState(
        presentationStorage,
        presentationUserId,
        presentationProjectId,
        {
          version: 1,
          structureVersion: model.structureVersion,
          expandedPartIds: kept.expandedPartIds,
          collapsedPartIds: kept.collapsedPartIds,
          expandedOccurrencePaths: before?.expandedOccurrencePaths ?? expandedOccurrencePaths,
          expandedListPartIds: kept.expandedListPartIds,
          chosenChildPartIdsByParent: kept.chosenChildPartIdsByParent,
          manualOffsets: before?.manualOffsets ?? manualOffsets,
          camera: savedCamera,
        },
      )
    } catch {
      // A full or blocked storage keeps nothing: the next visit opens fitted.
    }
  }, [
    expandedOccurrencePaths,
    focus,
    keepsCamera,
    manualOffsets,
    model.structureVersion,
    presentationProjectId,
    presentationUserId,
    presentationStorage,
    projectionState,
  ])
  useEffect(() => {
    savePresentation(cameraRef.current)
  }, [savePresentation])
  useEffect(() => {
    cameraRef.current = camera
    if (!keepsCamera || focus) return undefined
    savedCameraRef.current = camera
    const save = () => savePresentation(camera)
    pendingCameraSave.current = save
    const timer = setTimeout(save, CAMERA_SAVE_DELAY_MS)
    return () => clearTimeout(timer)
  }, [camera, focus, keepsCamera, savePresentation])
  useEffect(() => {
    const flush = () => pendingCameraSave.current?.()
    window.addEventListener('pagehide', flush)
    return () => {
      window.removeEventListener('pagehide', flush)
      flush()
    }
  }, [])

  // The blade and the rail row are two doors onto one expansion (decision 1).
  // A part is open when the projection draws something under it, an edge or
  // its list node: the rule the Stage draws data-expanded by. Closing clears
  // every occurrence of the part from the rail; opening marks every one, so
  // rail and stage stay one state (6A-d). The camera stays where it is: a
  // branch that lands off-screen waits for the hand, or F.
  // Closing a branch that holds the selection moves the selection to that
  // branch's own place, on the stage and in the rail (01f, answer A).
  const moveSelectionOutOfClosed = useCallback((
    next: MasterNodeTreeProjectionState,
    fromStage: boolean,
  ) => {
    if (!selection.occurrencePath) return
    const place = masterNodeTreeNearestDrawnPlace(
      model,
      projectMasterNodeTree(model, next, { childLimit }),
      selection,
    )
    if (!place || place === selection.occurrencePath) return
    const moved = selectMasterNodeTreeOccurrence(model, place)
    if (!moved?.partId) return
    if (fromStage) {
      stagePick.current = masterNodeTreeOccurrenceCardKey(model, {
        occurrencePath: place,
        partId: moved.partId,
      })
      setStageSelectionPath(place)
    }
    onSelectionChange(moved)
  }, [childLimit, model, onSelectionChange, selection])

  // One setter for both doors (01h). The clicked door decides the direction
  // from what it shows; both stores then take it as a set, each from its own
  // current value, so several clicks in one task compose and the rail and the
  // stage cannot drift apart.
  const setPartOpen = useCallback((
    partId: string,
    open: boolean,
    fromStage: boolean,
  ) => {
    const occurrencePaths = new Set(model.occurrences
      .filter((occurrence) => occurrence.partId === partId)
      .map(({ occurrencePath }) => occurrencePath))
    if (open) {
      setProjectionState((current) => expandMasterNodeTreePart(current, partId))
      setExpandedOccurrencePaths((current) => {
        const missing = [...occurrencePaths].filter((path) => !current.includes(path))
        return missing.length === 0 ? current : [...current, ...missing]
      })
      return
    }
    setProjectionState((current) => collapseMasterNodeTreePart(current, partId))
    setExpandedOccurrencePaths((current) => {
      const kept = current.filter((candidate) => !occurrencePaths.has(candidate))
      return kept.length === current.length ? current : kept
    })
    moveSelectionOutOfClosed(
      collapseMasterNodeTreePart(effectiveProjectionState, partId),
      fromStage,
    )
  }, [
    effectiveProjectionState,
    model.occurrences,
    moveSelectionOutOfClosed,
  ])
  // The stage blade: open when the card draws nothing under it, an edge or
  // its list node (the rule the Stage draws data-expanded by).
  const togglePartExpansion = useCallback((partId: string) => {
    const drawsChildren = projection.edges.some((edge) => edge.parentPartId === partId)
      || projection.listNodes.some((node) => node.parentPartId === partId)
    setPartOpen(partId, !drawsChildren, true)
  }, [projection, setPartOpen])

  // The rail row is the other door onto the same toggle (6A-d): any row of a
  // part opens or closes the part on the stage and marks every row of it.
  // Closing a row that held the focus brings the focus back to that row.
  const toggleOccurrenceExpanded = useCallback((occurrencePath: string) => {
    const occurrence = model.occurrences.find(
      (candidate) => candidate.occurrencePath === occurrencePath,
    )
    if (!occurrence) return
    // The rail row: the direction is what the row shows (01h).
    const wasExpanded = effectiveExpandedOccurrencePaths.includes(occurrencePath)
    setPartOpen(occurrence.partId, !wasExpanded, false)
    if (!wasExpanded) return
    const focusedChain = masterNodeTreeOccurrenceChain(
      model,
      focusedOccurrencePath,
    )
    if (focusedChain.some((candidate) => (
      candidate.occurrencePath === occurrencePath
    ))) setFocusedOccurrencePath(occurrencePath)
  }, [
    effectiveExpandedOccurrencePaths,
    focusedOccurrencePath,
    model,
    setFocusedOccurrencePath,
    setPartOpen,
  ])

  // `from` is the view the pick starts from when it is not this render's:
  // a pick off a focused path starts from the view the focus restores (01g review).
  const chooseSearchResult = useCallback((
    result: MasterNodeTreeSearchResult,
    from?: {
      projectionState: MasterNodeTreeProjectionState
      expandedOccurrencePaths: readonly string[]
    },
  ) => {
    const baseProjectionState = from?.projectionState ?? effectiveProjectionState
    const baseExpandedOccurrencePaths = from?.expandedOccurrencePaths ?? effectiveExpandedOccurrencePaths
    setSearchQuery('')
    if (!result.occurrence) {
      setScopeOccurrencePath(null)
      setProjectionState(scopeMasterNodeTree(
        baseProjectionState,
        result.card.definition.partId,
      ))
      // Scoping replaces the drawn graph, so it opens fitted (spec stage-camera).
      canvasActions.fitCamera()
      onSelectionChange(selectMasterNodeTreeDefinition(
        result.card.definition.partId,
      ))
      return
    }
    const exactSelection = selectMasterNodeTreeOccurrence(
      model,
      result.occurrence.occurrencePath,
    )
    if (!exactSelection) return
    setProjectionState(openMasterNodeTreePath(
      model,
      baseProjectionState,
      result.occurrence!.occurrencePath,
      { childLimit },
    ))
    setExpandedOccurrencePaths([...new Set([
      ...baseExpandedOccurrencePaths,
      ...initialRailExpansion(model, exactSelection),
    ])])
    setFocusedOccurrencePath(result.occurrence.occurrencePath)
    onSelectionChange(exactSelection)
  }, [
    canvasActions,
    childLimit,
    effectiveExpandedOccurrencePaths,
    effectiveProjectionState,
    model,
    onSelectionChange,
    setScopeOccurrencePath,
    setFocusedOccurrencePath,
  ])

  const focusOccurrence = useCallback((occurrencePath: string) => {
    if (railRows.some((row) => row.occurrence.occurrencePath === occurrencePath)) {
      setFocusedOccurrencePath(occurrencePath)
    }
  }, [railRows, setFocusedOccurrencePath])

  const moveRailFocus = useCallback((
    occurrencePath: string,
    movement: RailMovement,
  ) => {
    const index = railRows.findIndex(
      (row) => row.occurrence.occurrencePath === occurrencePath,
    )
    if (index < 0 || railRows.length === 0) return
    const current = railRows[index]!
    let target: MasterNodeTreeRailRow | undefined
    if (movement === 'next') target = railRows[Math.min(index + 1, railRows.length - 1)]
    else if (movement === 'previous') target = railRows[Math.max(index - 1, 0)]
    else if (movement === 'first') target = railRows[0]
    else if (movement === 'last') target = railRows.at(-1)
    else if (movement === 'parent') target = railRows.find((row) => (
      row.occurrence.occurrencePath === current.occurrence.parentOccurrencePath
    ))
    else target = railRows.find((row) => (
      row.occurrence.parentOccurrencePath === occurrencePath
    ))
    if (target) setFocusedOccurrencePath(target.occurrence.occurrencePath)
  }, [railRows, setFocusedOccurrencePath])

  // The menu's view of each parent's child order (01f-order): which parents
  // have a shared order, and each child's place in assembly order. A child
  // card stands for its places under the parent (one usage, or several for a
  // child placed more than once), in the order the model draws them.
  const childUsageIdsByParent = useMemo(() => {
    const byParent = new Map<string, Map<string, readonly string[]>>()
    for (const edge of model.edges) {
      const children = byParent.get(edge.parentPartId) ?? new Map<string, readonly string[]>()
      children.set(edge.childPartId, edge.usageIds)
      byParent.set(edge.parentPartId, children)
    }
    return byParent
  }, [model.edges])
  const assemblyRankByUsageId = useMemo(() => assemblyRanks(structure), [structure])
  // A parent drawn once per release is keyed `partId@releaseNodeId` on the
  // canvas; its order is its part's, so the order is read and written by the
  // definition's part id. The canvas key still names what holds still.
  const orderPartIdByKey = useMemo(() => new Map(
    masterNodeTreeCanvasCards(model).map((card) => [masterNodeTreeCardKey(card), card.definition.partId]),
  ), [model])
  const orderPartId = useCallback(
    (parentKey: string) => orderPartIdByKey.get(parentKey) ?? parentKey,
    [orderPartIdByKey],
  )
  // Each ordered parent's child usage ids exactly as they stand now (its
  // stored order, as drawn), so an Undo puts back interleaved places as
  // they were.
  const arrangedUsageIds = useCallback((partId: string): readonly string[] => (
    orderedStructure.usages
      .filter((usage) => usage.parentAssemblyPartId === partId)
      .sort((left, right) => left.sortOrder - right.sortOrder)
      .map((usage) => usage.usageId)
  ), [orderedStructure])
  const childOrder = useMemo<MasterNodeTreeChildOrderView>(() => ({
    hasCustomOrder: (parentPartId) => (childOrders?.[orderPartId(parentPartId)]?.length ?? 0) > 0,
    assemblyRank: (parentPartId, childKey) => Math.min(
      Number.POSITIVE_INFINITY,
      ...(childUsageIdsByParent.get(parentPartId)?.get(childKey) ?? []).map(
        (usageId) => assemblyRankByUsageId.get(usageId) ?? Number.POSITIVE_INFINITY,
      ),
    ),
  }), [assemblyRankByUsageId, childOrders, childUsageIdsByParent, orderPartId])
  // Show focused path (01g): narrows every parent on the way, from the given
  // view; the view from before the first focus is kept for leaving.
  const enterFocus = useCallback((
    occurrencePath: string,
    from: {
      projectionState: MasterNodeTreeProjectionState
      expandedOccurrencePaths: readonly string[]
      before: FocusState['before']
    },
  ): boolean => {
    const occurrence = model.occurrences.find((candidate) => candidate.occurrencePath === occurrencePath)
    const anchor = masterNodeTreeOccurrenceAnchor(structure, occurrencePath)
    if (!occurrence || !anchor) return false
    const { chainChildPartIdsByParent: chain, ...narrowed } = revealMasterNodeTreeOccurrence(
      model,
      { ...from.projectionState, chainChildPartIdsByParent: undefined, expandedListPartIds: [] },
      occurrencePath,
    )
    setProjectionState(narrowed)
    setFocus({
      anchor,
      partId: occurrence.partId,
      usageId: occurrence.usageId,
      before: from.before,
      knownChildren: Object.fromEntries(Object.keys(chain).map((parentKey) => [parentKey, childKeysOf(model, parentKey)])),
      extras: {},
    })
    // Starting it leaves the rail's "Focus on sub-assembly".
    setScopeOccurrencePath(null)
    setExpandedOccurrencePaths([...new Set([
      ...from.expandedOccurrencePaths,
      ...initialRailExpansion(model, { partId: occurrence.partId, occurrencePath }),
    ])])
    return true
  }, [model, setScopeOccurrencePath, structure])
  const endFocus = useCallback((restore: boolean) => {
    if (!focus) return
    setFocus(null)
    if (!restore) return
    setProjectionState(focus.before.projectionState)
    setExpandedOccurrencePaths(focus.before.expandedOccurrencePaths)
    canvasActions.restoreManualOffsets(focus.before.manualOffsets)
    canvasActions.restoreCamera(focus.before.camera)
  }, [canvasActions, focus])
  // The focused place moved: the focus follows it. Removed or archived: the
  // focus ends with a short note (01g).
  const focusFollowName = focus ? definitionsByPartIdFor(model, focus.partId) : null
  useEffect(() => {
    if (!focus || focusOccurrencePath || !revisionViewReady) return
    // The moved place itself, by its use, not any other place of the part (01g review).
    const place = focus.usageId === null
      ? undefined
      : model.occurrences.find((occurrence) => occurrence.usageId === focus.usageId)
    const anchor = place ? masterNodeTreeOccurrenceAnchor(structure, place.occurrencePath) : null
    if (place && anchor) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setFocus({ ...focus, anchor, partId: place.partId })
      return
    }
    endFocus(true)
    appToast.info('Focused path ended', {
      description: `${focusFollowName ?? 'That node'} is no longer in the tree.`,
    })
  }, [endFocus, focus, focusFollowName, focusOccurrencePath, model.occurrences, revisionViewReady, structure])

  const actions = useMemo<MasterNodeTreeBrowseActions>(() => ({
    ...canvasActions,
    // A drop or a reset in the menu (01f-order): the order goes to the server
    // as the parent's child usage ids, and what the menu hangs from holds
    // still through the change, as through a tick.
    arrangeChildren: (parentPartId, childKeys, anchor = 'list-node') => {
      if (!onChildOrderChange) return null
      const partId = orderPartId(parentPartId)
      const children = childUsageIdsByParent.get(parentPartId)
      const custom = (childOrders?.[partId]?.length ?? 0) > 0
      const current = custom ? arrangedUsageIds(partId) : null
      let usageIds: readonly string[] | null = null
      if (childKeys === null) {
        if (!custom) return null
      } else {
        usageIds = childKeys.flatMap((childKey) => children?.get(childKey) ?? [])
        if (usageIds.length === 0) return null
        if (current && usageIds.length === current.length
          && usageIds.every((usageId, index) => usageId === current[index])) return null
      }
      const hold = () => {
        if (anchor === 'card') canvasActions.holdOnScreen(parentPartId)
        else canvasActions.holdOnScreen(listNodeKey(parentPartId), parentPartId)
      }
      hold()
      onChildOrderChange(partId, usageIds)
      // The way back: the order exactly as it stood, by usage ids, so it
      // still names the same places once the change has drawn.
      return () => {
        hold()
        onChildOrderChange(partId, current)
      }
    },
    // A tick holds what the menu hangs from still on screen (01f-follow, J3):
    // its list node, or with none when it opened, the parent's card; the
    // camera shifts by its layout move in the same frame. A list node the
    // tick takes off the stage hands the hold to the parent's card. Only a
    // tick that changes something holds, so no hold waits for a layout
    // change that never comes.
    chooseListChild: (parentPartId, childPartId, selected, anchor = 'list-node') => {
      // A path parent's ticks while focused are for the visit (01g): they
      // add to its chain and go when the focus ends.
      if (focus && focusChain?.[parentPartId]) {
        if (anchor === 'card') canvasActions.holdOnScreen(parentPartId)
        else canvasActions.holdOnScreen(listNodeKey(parentPartId), parentPartId)
        setFocus((current) => current && withFocusTicks(current, parentPartId, [childPartId], selected))
        return
      }
      const next = selectMasterNodeTreeChild(
        model,
        effectiveProjectionState,
        parentPartId,
        childPartId,
        selected,
        { childLimit, selectedOccurrencePath: selection.occurrencePath },
      )
      if (next === effectiveProjectionState) return
      if (anchor === 'card') canvasActions.holdOnScreen(parentPartId)
      else canvasActions.holdOnScreen(listNodeKey(parentPartId), parentPartId)
      setProjectionState(next)
    },
    // The menu's "All" box: every visible row ticked or unticked as one change.
    chooseListChildren: (parentPartId, childPartIds, selected, anchor = 'list-node') => {
      if (focus && focusChain?.[parentPartId]) {
        if (anchor === 'card') canvasActions.holdOnScreen(parentPartId)
        else canvasActions.holdOnScreen(listNodeKey(parentPartId), parentPartId)
        setFocus((current) => current && withFocusTicks(current, parentPartId, childPartIds, selected))
        return
      }
      const next = childPartIds.reduce((state, childPartId) => selectMasterNodeTreeChild(
        model,
        state,
        parentPartId,
        childPartId,
        selected,
        { childLimit, selectedOccurrencePath: selection.occurrencePath },
      ), effectiveProjectionState)
      if (next === effectiveProjectionState) return
      if (anchor === 'card') canvasActions.holdOnScreen(parentPartId)
      else canvasActions.holdOnScreen(listNodeKey(parentPartId), parentPartId)
      setProjectionState(next)
    },
    // A search pick off the focused path ends the focus first, and the pick
    // starts from the view that brings back, not the focused one (01g).
    chooseSearchResult: (result) => {
      const onPath = result.occurrence !== null && result.occurrence !== undefined
        && focusPathOccurrencePaths.has(result.occurrence.occurrencePath)
      if (!focus || onPath) {
        chooseSearchResult(result)
        return
      }
      endFocus(true)
      chooseSearchResult(result, {
        // Focus left the rail's scope, so the restored view has none.
        projectionState: { ...focus.before.projectionState, scopePartId: null },
        expandedOccurrencePaths: focus.before.expandedOccurrencePaths,
      })
    },
    // The way back (spec rail-scope): the whole tree returns and the selection
    // is kept, so leaving a focus is not losing your place.
    clearScope: () => {
      setScopeOccurrencePath(null)
      canvasActions.fitCamera()
    },
    closeStructureDrawer: () => setStructureDrawerOpen(false),
    // One expansion behind two doors: the projection goes back to nothing
    // opened and the rail back to the master's own row, with the stored child
    // choices and the current scope kept — collapsing is not a reset.
    collapseAll: () => {
      const next = {
        ...createMasterNodeTreeProjectionState(),
        chosenChildPartIdsByParent: effectiveProjectionState.chosenChildPartIdsByParent,
        scopePartId: effectiveProjectionState.scopePartId,
      }
      setProjectionState(next)
      setExpandedOccurrencePaths([ROOT_OCCURRENCE_PATH])
      moveSelectionOutOfClosed(next, false)
    },
    focusOccurrence,
    focusRailRow,
    moveRailFocus,
    navigateToDefinition: (partId) => {
      // Navigating above the scope leaves it (owner, 10 Sep).
      setScopeOccurrencePath(null)
      setProjectionState(createMasterNodeTreeProjectionState())
      setExpandedOccurrencePaths([ROOT_OCCURRENCE_PATH])
      setFocusedOccurrencePath(ROOT_OCCURRENCE_PATH)
      setSearchQuery('')
      // Breadcrumb navigation replaces the drawn graph, so it opens fitted.
      canvasActions.fitCamera()
      // The master's crumb selects the master's place, row and card (01f).
      onSelectionChange(partId === model.rootPartId
        ? selectMasterNodeTreeOccurrence(model, ROOT_OCCURRENCE_PATH)
          ?? selectMasterNodeTreeDefinition(partId)
        : selectMasterNodeTreeDefinition(partId))
    },
    openStructureDrawer: () => setStructureDrawerOpen(true),
    resetChildChoices: () => setProjectionState({
      ...effectiveProjectionState,
      chosenChildPartIdsByParent: {},
    }),
    // A viewer's way back (5.22): the canvas as it was left, on the structure as it is now.
    restoreCanvas: (canvas) => {
      const restored = restoreMasterNodeTreeCanvas({
        canvas,
        current: projectionState,
        model,
        selection,
        structure,
        childLimit,
      })
      setProjectionState(restored.projectionState)
      setExpandedOccurrencePaths(restored.expandedOccurrencePaths)
      setScopeAnchor(restored.scopeAnchor)
      // A focus that was on when the viewer opened is on again (01g).
      const focusPath = canvas.focus ? resolveMasterNodeTreeOccurrenceAnchor(structure, canvas.focus.anchor) : null
      if (canvas.focus && focusPath) {
        enterFocus(focusPath, {
          projectionState: restored.projectionState,
          expandedOccurrencePaths: restored.expandedOccurrencePaths,
          before: {
            projectionState: restored.projectionState,
            expandedOccurrencePaths: restored.expandedOccurrencePaths,
            // The hand moves from before the focus, not the focused ones (01g review).
            manualOffsets: canvas.focus.manualOffsets ?? manualOffsets,
            camera: canvas.focus.camera,
          },
        })
      } else if (focus) endFocus(false)
    },
    focusPath: (occurrencePath) => {
      const occurrence = model.occurrences.find((candidate) => candidate.occurrencePath === occurrencePath)
      if (!occurrence) return
      const entered = enterFocus(occurrencePath, {
        projectionState,
        expandedOccurrencePaths,
        before: focus?.before ?? {
          projectionState: { ...projectionState, chainChildPartIdsByParent: undefined },
          expandedOccurrencePaths,
          manualOffsets,
          camera,
        },
      })
      if (!entered) return
      // Choosing it selects the card; the camera fits the whole path rather
      // than following the card, inside what the side card leaves of the
      // stage (01g review): clear of it as an overlay, and refitted once
      // when it docks.
      const exactSelection = selectMasterNodeTreeOccurrence(model, occurrencePath)
      stagePick.current = masterNodeTreeOccurrenceCardKey(model, occurrence)
      setStageSelectionPath(occurrencePath)
      setFocusedOccurrencePath(occurrencePath)
      if (exactSelection) onSelectionChange(exactSelection)
      canvasActions.fitCameraClear(isNarrow ? SIDE_CARD_OVERLAY_WIDTH : 0)
    },
    endFocusPath: (options) => endFocus(options?.restore ?? true),
    scopeToOccurrence: (occurrencePath) => {
      setScopeOccurrencePath(occurrencePath)
      // The scoped assembly opens one level if it was closed, the way a graph
      // opens (4c-Y draws its children); other expansion is untouched.
      const scopedPartId = model.occurrences.find(
        (occurrence) => occurrence.occurrencePath === occurrencePath,
      )?.partId
      if (scopedPartId) {
        setProjectionState(expandMasterNodeTreePart(effectiveProjectionState, scopedPartId))
        setExpandedOccurrencePaths((current) => (
          current.includes(occurrencePath) ? current : [...current, occurrencePath]
        ))
      }
      const insideScope = masterNodeTreeOccurrenceChain(
        model,
        selection.occurrencePath,
      ).some((occurrence) => occurrence.occurrencePath === occurrencePath)
      // A selection the scope does not contain has nowhere to sit: the rail
      // cannot show it and the stage no longer draws it (4c-Y).
      if (!insideScope && (selection.partId || selection.occurrencePath)) {
        onSelectionChange({ partId: null, occurrencePath: null })
      }
      // Scoping replaces the drawn graph, so it opens fitted (spec stage-camera).
      canvasActions.fitCamera()
    },
    selectDefinition: (partId) => {
      onSelectionChange(selectMasterNodeTreeDefinition(partId))
    },
    // A card picked on the stage selects its place (01f): the rail opens to
    // its row; an unplaced card stays a definition pick, on the stage only.
    selectOnStage: (partId) => {
      stagePick.current = partId
      const place = stagePickFor(partId)
      const exactSelection = place ? selectMasterNodeTreeOccurrence(model, place) : null
      if (!place || !exactSelection) {
        onSelectionChange(selectMasterNodeTreeDefinition(partId))
        return
      }
      setStageSelectionPath(place)
      setFocusedOccurrencePath(place)
      onSelectionChange(exactSelection)
    },
    selectOccurrenceOnStage: (occurrencePath, cardKey) => {
      const exactSelection = selectMasterNodeTreeOccurrence(model, occurrencePath)
      if (!exactSelection) return
      stagePick.current = cardKey
      setStageSelectionPath(occurrencePath)
      setFocusedOccurrencePath(occurrencePath)
      onSelectionChange(exactSelection)
    },
    selectOccurrence: (occurrencePath, options) => {
      const exactSelection = selectMasterNodeTreeOccurrence(model, occurrencePath)
      if (!exactSelection) return
      railPick.current = options?.glide ? occurrencePath : null
      setStageSelectionPath(null)
      setFocusedOccurrencePath(occurrencePath)
      // A hidden selection is revealed by the disclosure sync above, and the
      // canvas follows it into view (wave 1 walk fix 1).
      onSelectionChange(exactSelection)
    },
    setSearchQuery,
    showInRail: (occurrencePath) => {
      const occurrence = model.occurrences.find(
        (candidate) => candidate.occurrencePath === occurrencePath,
      )
      if (!occurrence) return
      // A row outside the rail's focus has nowhere to be drawn: the focus goes.
      if (scopeOccurrencePath && !masterNodeTreeOccurrenceChain(model, occurrencePath)
        .some((candidate) => candidate.occurrencePath === scopeOccurrencePath)) {
        setScopeOccurrencePath(null)
      }
      setExpandedOccurrencePaths((current) => {
        const chain = initialRailExpansion(model, { partId: occurrence.partId, occurrencePath })
        const missing = chain.filter((path) => !current.includes(path))
        return missing.length === 0 ? current : [...current, ...missing]
      })
      if (isNarrow) setStructureDrawerOpen(true)
      askPulse('rail', occurrencePath)
    },
    showOnCanvas: (occurrencePath) => {
      const occurrence = model.occurrences.find(
        (candidate) => candidate.occurrencePath === occurrencePath,
      )
      if (!occurrence) return
      // A place the focused path hides ends the focus, so it is drawn and
      // pulses; it opens on the view the focus restores (01g review).
      const leavingFocus = focus !== null && !focusPathOccurrencePaths.has(occurrencePath)
      if (leavingFocus) endFocus(true)
      else if (scopeOccurrencePath && !masterNodeTreeOccurrenceChain(model, occurrencePath)
        .some((candidate) => candidate.occurrencePath === scopeOccurrencePath)) {
        setScopeOccurrencePath(null)
      }
      setProjectionState(openMasterNodeTreePath(
        model,
        leavingFocus ? { ...focus.before.projectionState, scopePartId: null } : effectiveProjectionState,
        occurrencePath,
        { childLimit },
      ))
      const cardKey = masterNodeTreeOccurrenceCardKey(model, occurrence)
      revealCard(cardKey, isNarrow ? SIDE_CARD_OVERLAY_WIDTH : 0, { glide: true })
      askPulse('card', cardKey)
    },
    // One menu at a time (01f-follow, 7A): opening one closes any other.
    toggleListOpen: (parentPartId) => {
      setProjectionState(effectiveProjectionState.expandedListPartIds.includes(
        parentPartId,
      )
        ? {
          ...effectiveProjectionState,
          expandedListPartIds: effectiveProjectionState.expandedListPartIds.filter(
            (candidate) => candidate !== parentPartId,
          ),
        }
        : openOneList(effectiveProjectionState, parentPartId))
    },
    // Read from the latest state, not this render's: a fast list node drag
    // closes the menu on one pointer event and reopens it on the next, before
    // a render has handed over a fresh closure (01f-follow review).
    setListOpen: (parentPartId, open) => {
      setProjectionState((current) => {
        const isOpen = current.expandedListPartIds.includes(parentPartId)
        if (open) {
          return isOpen && current.expandedListPartIds.length === 1
            ? current
            : openOneList(current, parentPartId)
        }
        if (!isOpen) return current
        return {
          ...current,
          expandedListPartIds: current.expandedListPartIds.filter(
            (candidate) => candidate !== parentPartId,
          ),
        }
      })
    },
    toggleOccurrenceExpanded,
    togglePartExpansion,
  }), [
    arrangedUsageIds,
    askPulse,
    camera,
    canvasActions,
    endFocus,
    enterFocus,
    expandedOccurrencePaths,
    focus,
    focusChain,
    focusPathOccurrencePaths,
    manualOffsets,
    childLimit,
    childOrders,
    childUsageIdsByParent,
    chooseSearchResult,
    isNarrow,
    revealCard,
    scopeOccurrencePath,
    effectiveProjectionState,
    focusOccurrence,
    focusRailRow,
    model,
    moveRailFocus,
    onSelectionChange,
    projectionState,
    selection,
    setScopeOccurrencePath,
    structure,
    setFocusedOccurrencePath,
    stagePickFor,
    moveSelectionOutOfClosed,
    onChildOrderChange,
    orderPartId,
    toggleOccurrenceExpanded,
    togglePartExpansion,
  ])

  const focusSummary = useMemo(() => (focus && focusOccurrencePath ? {
    occurrencePath: focusOccurrencePath,
    partId: focus.partId,
    name: definitionsByPartIdFor(model, focus.partId) ?? '',
    pathOccurrencePaths: focusPathOccurrencePaths,
  } : null), [focus, focusOccurrencePath, focusPathOccurrencePaths, model])

  return {
    actions,
    breadcrumb,
    camera,
    canvasReturn,
    childOrder,
    definitionsByPartId,
    focusedOccurrencePath,
    layout,
    model,
    occurrenceRoute,
    projection,
    pulse,
    focus: focusSummary,
    railRows,
    responsive: {
      isNarrow,
      structureDrawerOpen: isNarrow && structureDrawerOpen,
    },
    revisionView,
    scope,
    search: { query: searchQuery, results: searchResults },
    railFocusOccurrencePath,
    railFocusRequest,
    selection,
    selectedCardKey,
    stagePickFor,
    stagePlaceFor,
    subAssemblies,
  }
}

/** Opens one parent's menu and closes every other (01f-follow, 7A). */
function openOneList(
  state: MasterNodeTreeProjectionState,
  parentPartId: string,
): MasterNodeTreeProjectionState {
  return expandMasterNodeTreeList({ ...state, expandedListPartIds: [] }, parentPartId)
}

/** A node's name in the model, or null where the model no longer holds it. */
function definitionsByPartIdFor(model: MasterNodeTreeModel, partId: string): string | null {
  return model.cards.find(({ definition }) => definition.partId === partId)?.definition.name ?? null
}

/** A tick in a path parent's "+N more" while focused: the visit's own (01g). */
function withFocusTicks(
  focus: FocusState,
  parentPartId: string,
  childPartIds: readonly string[],
  selected: boolean,
): FocusState {
  const current = focus.extras[parentPartId] ?? []
  const next = selected
    ? [...new Set([...current, ...childPartIds])]
    : current.filter((key) => !childPartIds.includes(key))
  return { ...focus, extras: { ...focus.extras, [parentPartId]: next } }
}
