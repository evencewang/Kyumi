import type { PartMembershipCandidate, PartSummary } from '../types'

/**
 * Uploaded files that do not belong to any Part yet.
 *
 * It answers one question — whether "Create Part" has anything to work with —
 * and the answer decides both whether the button is enabled and what its
 * disabled state says, which is why it is one function rather than a count
 * computed beside each.
 *
 * `/projects/{id}/parts` omits memberless leaves, and that is checked rather
 * than assumed to matter: a Part with no members contributes the empty set to
 * the union below, so listing it would change this count by exactly nothing.
 * Change 03 was to "fix the source"; it did not, because the source is not
 * wrong and relaxing it is the trap `part_catalog.py` names in a comment to
 * itself — the read keeps a Part only when its members are non-empty **and** a
 * subset of the caller's visible files, precisely because the empty set is a
 * subset of anything, so a memberless Part would become visible to every
 * caller including a file-scoped external collaborator.
 *
 * The same read does drop a Part holding a *mix* of visible and invisible
 * files, and that would over-report. It is unreachable from here: only an
 * external collaborator is scoped to individual files, no collaborator preset
 * grants `part.edit_members`, and the control this feeds checks that permission
 * before it ever consults the count.
 */
export function ungroupedFiles(
  files: readonly PartMembershipCandidate[],
  parts: readonly PartSummary[],
): PartMembershipCandidate[] {
  const grouped = new Set(parts.flatMap((part) => (
    part.members.map((member) => member.fileId)
  )))
  return files.filter((file) => !grouped.has(file.id))
}
