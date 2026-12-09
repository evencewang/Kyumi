export interface PlacementDisplayInput {
  occurrenceName?: string | null
  referenceDesignator?: string | null
}

/** User-authored placement identity, with duplicates removed and no graph IDs. */
export function placementDetailsLabel(input: PlacementDisplayInput): string | null {
  const details = [...new Set([
    input.occurrenceName?.trim(),
    input.referenceDesignator?.trim(),
  ].filter((value): value is string => Boolean(value)))]
  return details.length > 0 ? details.join(' · ') : null
}

export function occurrenceDisplayName(name: string, input: PlacementDisplayInput): string {
  const placement = placementDetailsLabel(input)
  return placement ? `${name} · ${placement}` : name
}
