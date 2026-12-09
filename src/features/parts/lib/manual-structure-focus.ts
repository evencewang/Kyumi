import type { ManualStructureFocus } from '../manual-reuse-runtime-client'
import { serializeOccurrencePath } from './occurrences'

export type ManualStructureFocusResolution =
  | {
      kind: 'preserve-origin'
      partId: string
      usageId: string
      occurrenceKey: string
    }
  | {
      kind: 'occurrence'
      partId: string
      usageId: string | null
      occurrenceKey: string
    }
  | {
      kind: 'occurrence-choices'
      partId: string
      usageId: string | null
      occurrenceKeys: string[]
    }
  | { kind: 'parent'; partId: string }
  | { kind: 'catalog'; partId: string }
  | { kind: 'refetch' }

const REFETCH = { kind: 'refetch' } as const

function exactOccurrenceKey(
  path: readonly string[] | null,
  usageId: string | null,
): string | null {
  if (!path) return null
  if (usageId && path.at(-1) !== usageId) return null
  try {
    return serializeOccurrencePath(path)
  } catch {
    return null
  }
}

/**
 * Turns the server's focus directive into a closed client action without
 * searching the visible tree by Part ID. Invalid or obsolete directives fall
 * back to a refetch; several paths remain several explicit choices.
 */
export function resolveManualStructureFocus(
  focus: ManualStructureFocus | null,
): ManualStructureFocusResolution {
  if (!focus) return REFETCH

  switch (focus.kind) {
    case 'preserve_origin': {
      if (!focus.partId || !focus.usageId || focus.occurrencePaths.length !== 0) return REFETCH
      const occurrenceKey = exactOccurrenceKey(focus.occurrencePath, focus.usageId)
      return occurrenceKey
        ? {
          kind: 'preserve-origin',
          partId: focus.partId,
          usageId: focus.usageId,
          occurrenceKey,
        }
        : REFETCH
    }
    case 'occurrence': {
      if (!focus.partId || focus.occurrencePaths.length !== 0) return REFETCH
      const occurrenceKey = exactOccurrenceKey(focus.occurrencePath, focus.usageId)
      return occurrenceKey
        ? {
          kind: 'occurrence',
          partId: focus.partId,
          usageId: focus.usageId,
          occurrenceKey,
        }
        : REFETCH
    }
    case 'occurrence_choices': {
      if (!focus.partId || focus.occurrencePath !== null || focus.occurrencePaths.length < 2) {
        return REFETCH
      }
      const occurrenceKeys = focus.occurrencePaths.map((path) => (
        exactOccurrenceKey(path, focus.usageId)
      ))
      if (occurrenceKeys.some((key) => key === null)) return REFETCH
      const uniqueKeys = [...new Set(occurrenceKeys as string[])]
      return uniqueKeys.length === focus.occurrencePaths.length
        ? {
          kind: 'occurrence-choices',
          partId: focus.partId,
          usageId: focus.usageId,
          occurrenceKeys: uniqueKeys,
        }
        : REFETCH
    }
    case 'parent':
      return focus.partId
        && focus.usageId === null
        && focus.occurrencePath === null
        && focus.occurrencePaths.length === 0
        ? { kind: 'parent', partId: focus.partId }
        : REFETCH
    case 'catalog':
      return focus.partId
        && focus.usageId === null
        && focus.occurrencePath === null
        && focus.occurrencePaths.length === 0
        ? { kind: 'catalog', partId: focus.partId }
        : REFETCH
    case 'refetch':
      return REFETCH
    case 'usage':
      // Older servers could return only a Usage ID. One Usage can expand to
      // several occurrence paths, so the client must not resolve it locally.
      return REFETCH
  }
}
