/**
 * The Files region's words for a write it refuses (R28, R74, R196, R239): a draft in review is locked; a released
 * revision, and the first one once frozen, is read only. The viewer's "Add a STEP file" reads the same (49 14A).
 */
export const FILES_LOCKED_LINE = 'Locked while in review. Withdraw to change it.'

export function filesFrozenLine(group: '2d3d' | 'related', revisionNumber: number): string {
  return group === '2d3d'
    ? `Model and drawings are frozen on Rev ${revisionNumber}`
    : `Files are frozen on Rev ${revisionNumber}`
}
