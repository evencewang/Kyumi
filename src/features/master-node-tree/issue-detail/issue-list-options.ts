import type { IssueKindFilterWire, IssueListSortWire, IssueSeverityFilterWire } from '@/features/_shared'

/*
 * The list's Kind and Severity choices are the Issue's own kinds and
 * severities, as its tags name them: `KINDS` and `SEVERITIES` in
 * `issue-tag-options.ts`, their one source. This module holds what only the
 * list has: Sort, the filters' shape and their wire form.
 */
export const SORTS = [
  { value: 'default', label: 'Default' },
  { value: 'newest', label: 'Newest' },
  { value: 'oldest', label: 'Oldest' },
  { value: 'severity', label: 'Severity' },
] as const

/**
 * The list's search, filters and order (LIST-02), the same four on both
 * cards: the title search, Kind and Severity (OR within, AND across) and
 * Sort. The server answers all four.
 */
export interface IssueListFilters {
  title: string
  kinds: readonly IssueKindFilterWire[]
  severities: readonly IssueSeverityFilterWire[]
  sort: IssueListSortWire
}

export const DEFAULT_ISSUE_LIST_FILTERS: IssueListFilters = {
  title: '', kinds: [], severities: [], sort: 'default',
}

/** The four as the list read sends them (`title_query`, `kind[]`, `severity[]`, `sort`). */
export interface IssueListWireFilters {
  kinds?: readonly IssueKindFilterWire[]
  severities?: readonly IssueSeverityFilterWire[]
  titleQuery?: string
  sort?: IssueListSortWire
}

/** The canvas list's pin scope, the Pins menu's one choice. */
export type IssuePinScope = 'all' | 'pinned' | 'unpinned'

/** The longest search the server takes (`title_query`, max 200). */
export const ISSUE_LIST_TITLE_MAX = 200

/**
 * The search as the server takes it: without the spaces around it (CF4).
 * The field keeps what the person typed.
 */
export function issueListTitleQuery(filters: Pick<IssueListFilters, 'title'>): string {
  return filters.title.trim()
}

/** Search, Kind or Severity narrows the list; Sort only orders it. */
export function issueListNarrowed(filters: IssueListFilters): boolean {
  return Boolean(issueListTitleQuery(filters) || filters.kinds.length || filters.severities.length)
}

/** Search, Kind or Severity, or a pin scope other than All: the list is filtered. */
export function issueListFiltered(filters: IssueListFilters, pinScope: IssuePinScope = 'all') {
  return issueListNarrowed(filters) || pinScope !== 'all'
}

/** Clear filters: search, Kind and Severity go; Sort stays, as it narrows nothing. */
export function clearedIssueListFilters(filters: IssueListFilters): IssueListFilters {
  return { ...filters, title: '', kinds: [], severities: [] }
}

/**
 * The filters the read sends: only the ones that narrow or order the list,
 * and none at all for the default list, so a default read keeps its wire and
 * its cache key exactly as before (the stage mirror reads that same key).
 * The search goes without its spaces, and Kind and Severity in one order
 * whatever order they were ticked in, so one list has one key (CF4).
 */
export function issueListWireFilters(
  filters: IssueListFilters | null | undefined,
): IssueListWireFilters | null {
  if (!filters) return null
  const titleQuery = issueListTitleQuery(filters)
  const wire: IssueListWireFilters = {
    ...(filters.kinds.length ? { kinds: filters.kinds.toSorted() } : {}),
    ...(filters.severities.length ? { severities: filters.severities.toSorted() } : {}),
    ...(titleQuery ? { titleQuery } : {}),
    ...(filters.sort !== 'default' ? { sort: filters.sort } : {}),
  }
  return Object.keys(wire).length ? wire : null
}

/**
 * One list's arrangement, as a key: the pin scope and the filters the read
 * sends. A bucket under a new arrangement is a new list, with its own order
 * and place (CF1).
 */
export function issueListArrangement(filters: IssueListFilters, pinScope: IssuePinScope = 'all'): string {
  return JSON.stringify([pinScope, issueListWireFilters(filters)])
}

export function toggle<T extends string>(values: readonly T[], value: T): T[] {
  return values.includes(value) ? values.filter((item) => item !== value) : [...values, value]
}

export function capitalize(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1)
}
