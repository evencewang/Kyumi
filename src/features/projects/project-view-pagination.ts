export const PROJECT_VIEW_PAGE_SIZE = 18

export type ProjectViewPageItem = number | 'gap'

export function clampProjectViewPage(page: number, totalItems: number): number {
  const pageCount = Math.max(1, Math.ceil(totalItems / PROJECT_VIEW_PAGE_SIZE))
  return Math.min(Math.max(1, Math.trunc(page) || 1), pageCount)
}

// Retained only for nested one-project structure rows. Catalog pages are
// served by the numbered backend endpoint.
export function projectViewPageSlice<T>(items: readonly T[], page: number): T[] {
  const currentPage = clampProjectViewPage(page, items.length)
  const start = (currentPage - 1) * PROJECT_VIEW_PAGE_SIZE
  return items.slice(start, start + PROJECT_VIEW_PAGE_SIZE)
}

export function projectViewPageItems(page: number, pageCount: number): ProjectViewPageItem[] {
  if (pageCount <= 0) return []
  const currentPage = Math.min(Math.max(1, page), pageCount)
  const pageNumbers = [...new Set([
    1,
    2,
    pageCount - 1,
    pageCount,
    currentPage - 1,
    currentPage,
    currentPage + 1,
  ].filter((candidate) => candidate >= 1 && candidate <= pageCount))].sort((a, b) => a - b)

  const items: ProjectViewPageItem[] = []
  for (const pageNumber of pageNumbers) {
    const previous = items.at(-1)
    if (typeof previous === 'number' && pageNumber > previous + 1) items.push('gap')
    items.push(pageNumber)
  }
  return items
}

export function toggleProjectViewPageSelection(
  selectedIds: ReadonlySet<string>,
  pageIds: readonly string[],
): Set<string> {
  const allPageSelected = pageIds.length > 0 && pageIds.every((id) => selectedIds.has(id))
  const next = new Set(selectedIds)
  for (const id of pageIds) {
    if (allPageSelected) next.delete(id)
    else next.add(id)
  }
  return next
}

export function sameProjectViewSelection(
  selectedIds: ReadonlySet<string>,
  scopedIds: ReadonlySet<string>,
): boolean {
  return scopedIds.size > 0 && selectedIds.size === scopedIds.size
    && [...scopedIds].every((id) => selectedIds.has(id))
}
