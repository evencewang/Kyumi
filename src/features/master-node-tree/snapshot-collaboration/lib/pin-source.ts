import { INDEXING_TOOLS, indexingReason } from '@kyumi-ai/cad-engine/indexing-reasons'

import type { MasterNodeTreeCheckinFile } from '../../side-card/types'
import type { MasterNodeTreeSnapshotTarget } from '../types'

/** A shown draft's files, as its read names them (R263). */
interface PinDraft {
  id: string
  fromRevision: number
  files: readonly {
    slot: 'model' | 'drawing' | 'related'
    fileId: string
    fileVersionId: string
    fileName: string
    fileType: MasterNodeTreeCheckinFile['fileType']
    versionNumber: number
    addedAt: string
  }[]
  keptModel: { fileVersionId: string } | null
  keptDrawing: { fileVersionId: string } | null
}

/** Where Place pin puts a pin down, and on which revision its issue lands. */
export interface MasterNodeTreePinSource {
  partId: string
  /** The shown revision, or the shown draft's from-revision (R212). */
  revisionNumber: number
  draftId: string | null
  /** The model Place pin opens (R325, R326). */
  target: MasterNodeTreeSnapshotTarget
  /** The drawing beside it, for the viewer head's 3D | 2D toggle. */
  alternate: MasterNodeTreeSnapshotTarget | null
  /** Exact model/drawing rows for G11's chooser, including proven disabled reasons. */
  choices: readonly {
    target: MasterNodeTreeSnapshotTarget
    enabled: boolean
    disabledReason: string | null
  }[]
}

/** The reasons a pin source gives a file: its model still processing, or failed. */
export const PIN_SOURCE_MODEL_PROCESSING_REASON = 'The model is still processing.'
/** As the side card's file tile words a failed processing. */
export const PIN_SOURCE_MODEL_FAILED_REASON = 'Processing failed'

/** What `pinSourceModelReadiness` answers. Only `ready` takes a pin; every other answer waits or has failed. */
export type PinSourceModelReadiness = 'ready' | 'failed' | 'waiting' | 'indexing' | 'indexing-failed'

/**
 * A model's readiness for Place pin (card 5.21): its flat processing job's status where it has one; a project STEP has
 * none since 3.5, so its CAD bundle's status, the read the viewer loads by (4.7b). Ready only when one says ready;
 * failed on a failed job or a failed or unsupported bundle; otherwise it waits. Two of the waits are the bundle watch's
 * own (show-cad-indexing-progress design Decision 4): `indexing`, a model that can be viewed while its index of faces
 * and edges is made, and `indexing-failed`, one whose index failed after it was viewable. Neither takes a pin.
 */
export function pinSourceModelReadiness(
  flat: string | null | undefined,
  bundle: string | null | undefined,
): PinSourceModelReadiness {
  if (flat === 'ready') return 'ready'
  if (flat === 'failed') return 'failed'
  if (flat) return 'waiting'
  if (bundle === 'ready') return 'ready'
  if (bundle === 'indexing' || bundle === 'indexing-failed') return bundle
  return bundle === 'failed' || bundle === 'unsupported' ? 'failed' : 'waiting'
}

/**
 * Why Place pin waits on a model that is being indexed, or whose indexing failed (show-cad-indexing-progress design
 * Decision 4; AUTHORING C7): the viewer engine's own sentence for "Place Pin", from its one definition, never a copy of
 * the words. Null for any other readiness, where the source's own words stand ("The model is still processing.",
 * "Processing failed").
 */
export function pinSourceIndexingReason(readiness: PinSourceModelReadiness): string | null {
  if (readiness === 'indexing') return indexingReason(INDEXING_TOOLS.placePin)
  if (readiness === 'indexing-failed') return indexingReason(INDEXING_TOOLS.placePin, { failed: true })
  return null
}

/** A refusal that only waits on the model's processing, or on its index: its state may lift it. */
export function pinSourceProcessingRefusal(reason: string | null): boolean {
  return reason === PIN_SOURCE_MODEL_PROCESSING_REASON || reason === PIN_SOURCE_MODEL_FAILED_REASON
    || reason === pinSourceIndexingReason('indexing') || reason === pinSourceIndexingReason('indexing-failed')
}

type PinSourceFilesInput = Omit<PinSourceInput, 'processed' | 'failed' | 'waitingReason'>

type PinSourceInput = {
  partId: string
  nodeId: string
  checkinId: string
  revisionNumber: number | null
  files: readonly MasterNodeTreeCheckinFile[]
  draft: PinDraft | null
  writeAccess: MasterNodeTreeSnapshotTarget['writeAccess']
  processed: (fileVersionId: string) => boolean
  /** The model's processing failed, where the reader knows it. */
  failed?: (fileVersionId: string) => boolean
  /**
   * Why a model that is not processed waits, where the reader has its own reason (`pinSourceIndexingReason`: the model
   * is being indexed, or its indexing failed); null or absent leaves the source's own words.
   */
  waitingReason?: (fileVersionId: string) => string | null
}

/**
 * What Place pin opens on the node shown (F9): the model of the shown draft
 * (its own, else the one it keeps) or of the shown revision, with the drawing
 * beside it for the head's toggle. It opens the model while that model is
 * processed, and the drawing otherwise, so a revision with a drawing alone,
 * or with a model still processing, still takes a pin (R325, R326). Offered
 * while the revision takes issues; one off a release takes none.
 */
export function masterNodeTreePinSource(input: PinSourceInput): MasterNodeTreePinSource | null {
  const views = pinSourceViews(input)
  if (!views) return null
  // Both present: the model (R326), unless it is not processed yet.
  const target = views.modelReady ? views.model : views.drawing
  if (!target) return null
  return {
    partId: input.partId,
    revisionNumber: views.revisionNumber,
    draftId: views.draftId,
    target,
    alternate: target === views.model ? views.drawing : views.model,
    choices: views.choices,
  }
}

/**
 * The node's source as it travels with a viewer the card opens (PIN-02):
 * the same choices, kept even while nothing is placeable yet (a model still
 * processing and no drawing), so the viewer can take the file on show once
 * its own processing says it is ready.
 */
export function masterNodeTreeViewerPinSource(input: PinSourceInput): MasterNodeTreePinSource | null {
  const views = pinSourceViews(input)
  if (!views) return null
  const target = views.modelReady ? views.model : views.drawing ?? views.model
  if (!target) return null
  return {
    partId: input.partId,
    revisionNumber: views.revisionNumber,
    draftId: views.draftId,
    target,
    alternate: target === views.model ? views.drawing : views.model,
    choices: views.choices,
  }
}

/**
 * The model Place pin would open on the node shown, before its readiness is known (card 5.21): the side card reads
 * that model's CAD bundle status with it.
 */
export function masterNodeTreePinSourceModel(input: PinSourceFilesInput): MasterNodeTreeSnapshotTarget | null {
  return pinSourceFiles(input)?.model ?? null
}

function pinSourceFiles(input: PinSourceFilesInput) {
  if (!input.writeAccess.allowed) return null
  const revisionNumber = input.draft ? input.draft.fromRevision : input.revisionNumber
  if (revisionNumber === null) return null
  const base = {
    partId: input.partId,
    nodeId: input.nodeId,
    revisionNumber,
    draftId: input.draft?.id ?? null,
    checkinId: input.checkinId,
    writeAccess: input.writeAccess,
  }
  const revisionFile = (role: MasterNodeTreeCheckinFile['role'], fileVersionId?: string) => {
    const file = input.files.find((candidate) => (
      candidate.role === role
      && candidate.fileDeletedAt === null
      && (fileVersionId === undefined || candidate.fileVersionId === fileVersionId)
    ))
    if (!file) return null
    return {
      ...base,
      fileId: file.fileId,
      fileVersionId: file.fileVersionId,
      fileName: file.fileName,
      fileType: file.fileType,
      versionNumber: file.versionNumber,
      mimeType: file.mimeType,
      contentHash: file.contentHash,
      createdAt: file.createdAt,
      fileDeletedAt: null,
      mode: role === 'model' ? '3d' : '2d',
    } satisfies MasterNodeTreeSnapshotTarget
  }
  const view = (role: MasterNodeTreeCheckinFile['role']): MasterNodeTreeSnapshotTarget | null => {
    const draft = input.draft
    if (!draft) return revisionFile(role)
    const own = draft.files.find((file) => file.slot === role)
    if (own) {
      return {
        ...base,
        fileId: own.fileId,
        fileVersionId: own.fileVersionId,
        fileName: own.fileName,
        fileType: own.fileType,
        versionNumber: own.versionNumber,
        mimeType: '',
        contentHash: '',
        createdAt: own.addedAt,
        fileDeletedAt: null,
        mode: role === 'model' ? '3d' : '2d',
        draftOwn: true,
      }
    }
    const kept = role === 'model' ? draft.keptModel : draft.keptDrawing
    return kept ? revisionFile(role, kept.fileVersionId) : null
  }
  return { revisionNumber, draftId: base.draftId, model: view('model'), drawing: view('drawing') }
}

function pinSourceViews(input: PinSourceInput) {
  const files = pinSourceFiles(input)
  if (!files) return null
  const { revisionNumber, draftId, model, drawing } = files
  const modelReady = Boolean(model && input.processed(model.fileVersionId))
  const modelFailed = Boolean(model && !modelReady && input.failed?.(model.fileVersionId))
  // The reader's own reason for the wait (the model is being indexed, or its indexing failed), ahead of these words.
  const waitingReason = model && !modelReady ? input.waitingReason?.(model.fileVersionId) ?? null : null
  const choices = [
    ...(model ? [{
      target: model,
      enabled: modelReady,
      disabledReason: modelReady
        ? null
        : waitingReason ?? (modelFailed ? PIN_SOURCE_MODEL_FAILED_REASON : PIN_SOURCE_MODEL_PROCESSING_REASON),
    }] : []),
    ...(drawing ? [{ target: drawing, enabled: true, disabledReason: null }] : []),
  ]
  return { revisionNumber, draftId, model, drawing, modelReady, choices }
}
