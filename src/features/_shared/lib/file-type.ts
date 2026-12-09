import type { components } from '../transport/generated/schema'

/**
 * What a file's type may be (R334): a related file may be of any type at all,
 * so the server serves `pdf`, `image`, `cad` and `other`. The generated
 * client carries all four since the create window's backend, and this is that
 * type, not a copy of it.
 *
 * A type the app does not know still reads as `other` rather than refusing
 * the response it arrived in: one related row must never take a part's whole
 * read down with it (the contract review, F10), and a client is always older
 * than some server.
 */
export type WireFileType = components['schemas']['FileType']

const WIRE_FILE_TYPES = new Set<string>(
  ['pdf', 'image', 'cad', 'other'] satisfies WireFileType[],
)

function isWireFileType(value: unknown): value is WireFileType {
  return typeof value === 'string' && WIRE_FILE_TYPES.has(value)
}

/** The type this value names, or `other` for anything the app does not know. */
export function readFileType(value: unknown): WireFileType {
  return isWireFileType(value) ? value : 'other'
}

/** The three a viewer renders: a 3D model, a drawing, an image. */
export type ViewableFileType = Exclude<WireFileType, 'other'>

/**
 * The viewer's own type, or null for a file no viewer can show (a related
 * file of any other type: its row offers a download and no view, R334).
 */
export function viewableFileType(value: WireFileType): ViewableFileType | null {
  return value === 'other' ? null : value
}

/**
 * What each type's extensions are, exactly as the server holds them
 * (`_FILE_TYPE_EXTENSIONS` in `app/repositories/files.py`). A file created as
 * one of the three must carry one of that type's extensions or the upload is
 * refused `file_extension_mismatch`, so this table is not a preference: it is
 * the wire's own.
 */
const TYPE_EXTENSIONS: Readonly<Record<ViewableFileType, readonly string[]>> = {
  pdf: ['pdf'],
  image: ['png', 'jpg', 'jpeg'],
  cad: ['step', 'stp', 'iges', 'igs', 'stl', 'glb'],
}

/**
 * What the app creates a picked file as (R334): a drawing, an image or a
 * model by the extensions above, and **everything else** `other`, which is
 * what makes a SolidWorks part or a spreadsheet a related file at all.
 *
 * The name decides and the browser's type is never asked: a `.heic` the
 * browser calls an image, or a PDF with no extension, would be refused by the
 * server for the type it was created as.
 */
export function fileTypeForUpload(file: { name: string }): WireFileType {
  const extension = fileExtension(file.name)
  if (!extension) return 'other'
  for (const [type, extensions] of Object.entries(TYPE_EXTENSIONS)) {
    if (extensions.includes(extension)) return type as WireFileType
  }
  return 'other'
}

/** The extension a name carries, trimmed and lower case, without its dot. */
export function fileExtension(fileName: string): string {
  const name = fileName.trim()
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).trim().toLowerCase() : ''
}
