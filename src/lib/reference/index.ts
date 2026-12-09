export { MATERIALS, type MaterialOption } from './materials'
export { PROCESSES, type ProcessOption } from './processes'
export { SURFACE_FINISHES, type SurfaceFinishOption } from './surface-finishes'
export { ENVIRONMENTAL_CHIPS, type EnvironmentalChip } from './environmental-conditions'

interface ReferenceEntry {
  id: string
  label: string
  aliases: string[]
}

/**
 * Find a reference entry whose label or alias matches the given free-text
 * value (case-insensitive substring). Returns the canonical label so extracted
 * PDF strings like "AL 6061-T6" normalize to "Aluminum 6061-T6".
 */
export function matchReferenceLabel<T extends ReferenceEntry>(
  entries: readonly T[],
  value: string | undefined,
): string | undefined {
  if (!value) return undefined
  const needle = value.toLowerCase().trim()
  if (!needle) return undefined

  const exact = entries.find((e) => e.label.toLowerCase() === needle)
  if (exact) return exact.label

  const aliasHit = entries.find(
    (e) =>
      e.aliases.some((a) => a.toLowerCase() === needle) ||
      e.label.toLowerCase().includes(needle) ||
      e.aliases.some((a) => needle.includes(a.toLowerCase())),
  )
  return aliasHit?.label
}
