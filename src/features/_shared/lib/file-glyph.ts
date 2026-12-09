import type { KyumiGlyphName } from '@/design-system'

import { fileExtension, type WireFileType } from './file-type'

/**
 * What a file row wears (R334): a related file may be of any type, so the
 * three the app renders keep their own glyphs and everything else is read
 * from the name's extension family. Nothing new is drawn: these are glyphs
 * the app already ships, and the sheet is locked.
 *
 * A family, not a format: one glyph stands for all the spreadsheets, one for
 * all the written documents, one for everything that is a bundle of files,
 * and the paperclip for a name that says nothing about what it holds.
 *
 * Shared (03c-1) so the side card, New part and the commit window read a
 * file the same way.
 */
const SHEET_EXTENSIONS = new Set(['xlsx', 'xls', 'xlsm', 'csv', 'tsv', 'ods', 'numbers'])
const DOCUMENT_EXTENSIONS = new Set([
  'doc', 'docx', 'odt', 'pages', 'rtf', 'txt', 'md', 'ppt', 'pptx', 'key', 'odp',
])
const ARCHIVE_EXTENSIONS = new Set(['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz'])

/**
 * The glyph a file of this type and name wears, or null for an image, which
 * has a drawn glyph of its own rather than one from the set.
 */
export function fileGlyphName(
  file: { fileName: string; fileType: WireFileType },
): KyumiGlyphName | null {
  if (file.fileType === 'image') return null
  if (file.fileType === 'cad') return 'part'
  if (file.fileType === 'pdf') return 'drawing'
  const extension = fileExtension(file.fileName)
  if (SHEET_EXTENSIONS.has(extension)) return 'requirement'
  if (DOCUMENT_EXTENSIONS.has(extension)) return 'drawing'
  if (ARCHIVE_EXTENSIONS.has(extension)) return 'folder'
  return 'attach'
}
