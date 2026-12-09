import type { DraftFile, DraftKeptFile } from '@/features/drafts'

/** One Files row as the Send and Review steps write it. */
export interface UprevFileRowData {
  key: string
  name: string
  meta: string | null
}

/**
 * The Files rows of a draft or an ask, in the request read's one order
 * (§4.4): the model, the drawing (each its own, else kept from the
 * from-revision, "kept from Rev 2"), then the related rows by name, with no
 * meta of their own.
 */
export function uprevFileRows({
  files,
  keptModel,
  keptDrawing,
  fromRevision,
}: {
  files: readonly DraftFile[]
  keptModel: DraftKeptFile | null
  keptDrawing: DraftKeptFile | null
  fromRevision: number
}): UprevFileRowData[] {
  const kept = `kept from Rev ${fromRevision}`
  const own = (slot: 'model' | 'drawing') => files.find((file) => file.slot === slot) ?? null
  const model = own('model')
  const drawing = own('drawing')
  return [
    ...(model ? [{ key: model.id, name: model.fileName, meta: 'model' }]
      : keptModel ? [{ key: 'kept-model', name: keptModel.fileName, meta: kept }] : []),
    ...(drawing ? [{ key: drawing.id, name: drawing.fileName, meta: 'drawing' }]
      : keptDrawing ? [{ key: 'kept-drawing', name: keptDrawing.fileName, meta: kept }] : []),
    ...files
      .filter((file) => file.slot === 'related')
      .sort((left, right) => left.fileName.localeCompare(right.fileName))
      .map((file) => ({ key: file.id, name: file.fileName, meta: null })),
  ]
}

/**
 * The commit window's Files rows (03c): the draft's own files only, the
 * model, the drawing, then the related rows by name. A revision holds exactly
 * the files added in its draft (Jimmy 8 Oct, ruling 1), so nothing reads as
 * kept from the base.
 */
export function draftOwnFileRows(files: readonly DraftFile[]): (UprevFileRowData & { file: DraftFile })[] {
  const own = (slot: DraftFile['slot']) => files.filter((file) => file.slot === slot)
  return [
    ...own('model').map((file) => ({ key: file.id, name: file.fileName, meta: 'model', file })),
    ...own('drawing').map((file) => ({ key: file.id, name: file.fileName, meta: 'drawing', file })),
    ...own('related')
      .sort((left, right) => left.fileName.localeCompare(right.fileName))
      .map((file) => ({ key: file.id, name: file.fileName, meta: null, file })),
  ]
}

/** The model an ask or a draft opens in 3D: its own, else the one kept from the from-revision; none, null. */
export function askModelFile(read: {
  files: readonly DraftFile[]
  keptModel: DraftKeptFile | null
}): { fileId: string; fileVersionId: string } | null {
  const own = read.files.find((file) => file.slot === 'model')
  const model = own ?? read.keptModel
  return model ? { fileId: model.fileId, fileVersionId: model.fileVersionId } : null
}
