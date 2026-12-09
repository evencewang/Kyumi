import { ageWord } from '@/lib/format-time'

import type { MasterNodeTreeCheckinFile } from '../types'
import { EMPTY_DISPLAY } from '@/lib/ui-copy'

/**
 * The row's date (MNT Side Card v2 4A-a), the rebuild's one date word: "2h"
 * today, "Tue" this week, "21 Aug" before that (R341).
 */
export function shortDate(value: string): string {
  return ageWord(value) || value
}

/**
 * The file's type as the row and the detail read it: the extension upper-cased
 * ("STEP", "PDF"), or the mime subtype when the name carries no extension.
 */
export function fileTypeLabel(
  file: Pick<MasterNodeTreeCheckinFile, 'fileName' | 'mimeType'>,
): string {
  const extension = /\.([A-Za-z0-9]+)$/.exec(file.fileName)?.[1]
  if (extension) return extension.toUpperCase()
  const subtype = file.mimeType.split('/')[1]
  return (subtype || file.mimeType).toUpperCase()
}

/** Compact binary size used by the ruled file rows and upload batch. */
export function fileSizeLabel(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return EMPTY_DISPLAY
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  const value = bytes / (1024 * 1024)
  const rounded = Math.round(value * 10) / 10
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)} MB`
}

/**
 * The file detail's Rev line (the spec's file detail, no em dash): "Rev 3 ·
 * latest", "Rev 2 · superseded by Rev 3", or plain "Rev 1" while Revision 1
 * is open. Only Revision 1 needs `files_editable` to say whether it is
 * frozen; while that is not read, a current Revision 1 reads plain.
 */
export function masterNodeTreeFileRevisionLine(input: {
  revisionNumber: number
  isCurrent: boolean
  currentNumber: number | null
  editable: boolean | null | undefined
}): string {
  const rev = `Rev ${input.revisionNumber}`
  if (!input.isCurrent) {
    return input.currentNumber !== null && input.currentNumber !== input.revisionNumber
      ? `${rev} · superseded by Rev ${input.currentNumber}`
      : rev
  }
  const frozen = input.revisionNumber > 1 || input.editable === false
  return frozen ? `${rev} · latest` : rev
}
