import type { StructureReadDefinition } from './occurrences'

export interface PartCatalogEntry extends StructureReadDefinition {
  usageLabel: string
}

function usageLabel(definition: StructureReadDefinition): string {
  if (definition.productUsageStatus === 'not_used_in_product') {
    return definition.usedInUnplacedAssembly
      ? 'Not used in product · Used in an unplaced Assembly'
      : 'Not used in product'
  }
  if (definition.productUsageStatus === 'in_product') return 'Used in product'
  if (definition.productUsageStatus === 'redacted') return 'Usage details limited'
  return 'Usage status unavailable'
}

/** Search only the already authorized server projection; it never fills gaps. */
export function partCatalogEntries(
  definitions: readonly StructureReadDefinition[],
  { query = '', kind }: { query?: string; kind?: 'part' | 'assembly' } = {},
): PartCatalogEntry[] {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  return definitions
    .filter((definition) => !definition.archived)
    .filter((definition) => !kind || definition.kind === kind)
    .filter((definition) => {
      if (terms.length === 0) return true
      const haystack = [
        definition.name,
        definition.partNumber ?? '',
        definition.kind === 'assembly' ? 'assembly' : 'part',
        definition.revisionNumber === null ? '' : `revision ${definition.revisionNumber}`,
      ].join(' ').toLocaleLowerCase()
      return terms.every((term) => haystack.includes(term))
    })
    .map((definition) => ({ ...definition, usageLabel: usageLabel(definition) }))
}
