import { useEffect, useMemo, useRef, useState } from 'react'
import { Boxes, PackagePlus, Search } from 'lucide-react'

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

import { partCatalogEntries } from './lib/part-catalog'
import type { StructureReadDefinition } from './lib/occurrences'

function countLabel(count: number, singular: string, plural: string) {
  return `${count} ${count === 1 ? singular : plural}`
}

/**
 * Authorized definition catalog. Its input is the server-filtered Product
 * Structure projection; search narrows that list and never reconstructs
 * hidden definitions or counts.
 */
export function PartCatalogDialog({
  open,
  focusPartId,
  focusRequestKey = 0,
  searchFocusRequestKey = 0,
  definitions,
  canPlace,
  placeDisabledReason,
  onUseExisting,
  onOpenChange,
}: {
  open: boolean
  /** Authorized definition to reveal after an authoritative focus directive. */
  focusPartId?: string | null
  /** Distinguishes repeated authoritative focus intents for the same Part. */
  focusRequestKey?: number
  /** Focuses a stable catalog control when a focused definition was archived. */
  searchFocusRequestKey?: number
  definitions: readonly StructureReadDefinition[]
  canPlace: boolean
  placeDisabledReason?: string
  onUseExisting?: (partId: string) => void
  onOpenChange: (open: boolean) => void
}) {
  const filterKey = focusPartId
    ? `${focusPartId}:${focusRequestKey}`
    : searchFocusRequestKey > 0
      ? `browse:${searchFocusRequestKey}`
      : 'browse'
  const [filters, setFilters] = useState<{
    key: string
    query: string
    kind: 'all' | 'part' | 'assembly'
  }>({ key: filterKey, query: '', kind: 'all' })
  // A focus directive is a new catalog intent. Deriving empty filters for its
  // key reveals the authorized target without a state-setting Effect; the
  // first user edit adopts that key and remains under the user's focus.
  const query = filters.key === filterKey ? filters.query : ''
  const kind = filters.key === filterKey ? filters.kind : 'all'
  const focusTargetRef = useRef<HTMLLIElement | null>(null)
  const searchFocusRef = useRef<HTMLInputElement | null>(null)
  const entries = useMemo(() => partCatalogEntries(definitions, {
    query,
    kind: kind === 'all' ? undefined : kind,
  }), [definitions, kind, query])

  useEffect(() => {
    if (!open || (!focusPartId && searchFocusRequestKey === 0)) return
    const target = focusPartId ? focusTargetRef.current : searchFocusRef.current
    target?.focus()
    target?.scrollIntoView?.({ block: 'nearest' })
  }, [focusPartId, focusRequestKey, open, searchFocusRequestKey])

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        initialFocus={focusPartId
          ? focusTargetRef
          : searchFocusRequestKey > 0
            ? searchFocusRef
            : undefined}
        className="workspace-mockup-dialog max-h-[90vh] overflow-hidden border border-border bg-background p-0 shadow-xl sm:max-w-[720px]"
      >
        <DialogHeader className="gap-1 border-b border-border px-5 py-4 pr-12 text-left">
          <DialogTitle className="flex items-center gap-2 text-lg font-semibold text-foreground">
            <Boxes className="h-4 w-4 text-primary" aria-hidden="true" />
            Part catalog
          </DialogTitle>
          <DialogDescription className="text-xs leading-relaxed text-muted-foreground">
            Find authorized Parts and Assemblies, including definitions that are not currently in the product.
          </DialogDescription>
        </DialogHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-4 px-5 py-4">
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_180px]">
            <label className="k-field-frame flex h-8 items-center gap-2 px-2.5 text-[var(--k-text-tertiary)]">
              <span className="sr-only">Search Parts and Assemblies</span>
              <Search
                className="pointer-events-none h-4 w-4 shrink-0"
                aria-hidden="true"
              />
              <input
                ref={searchFocusRef}
                type="search"
                aria-label="Search Parts and Assemblies"
                value={query}
                onChange={(event) => setFilters((current) => ({
                  key: filterKey,
                  query: event.target.value,
                  kind: current.key === filterKey ? current.kind : 'all',
                }))}
                placeholder="Name, Part number, kind, or revision"
                className="h-full flex-1 p-0 [font:var(--k-text-ui)]"
              />
            </label>
            <label className="block">
              <span className="sr-only">Filter catalog by kind</span>
              <select
                aria-label="Filter catalog by kind"
                value={kind}
                onChange={(event) => setFilters((current) => ({
                  key: filterKey,
                  query: current.key === filterKey ? current.query : '',
                  kind: event.target.value as typeof kind,
                }))}
                className="k-input w-full"
              >
                <option value="all">Parts and Assemblies</option>
                <option value="part">Parts</option>
                <option value="assembly">Assemblies</option>
              </select>
            </label>
          </div>

          <div className="max-h-[min(62vh,560px)] overflow-y-auto pr-1">
            {entries.length === 0 ? (
              <p role="status" className="rounded-xl border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
                No authorized Parts or Assemblies match this search.
              </p>
            ) : (
              <ul aria-label="Part catalog results" className="space-y-3">
                {entries.map((entry) => {
                  const isFocusTarget = entry.partId === focusPartId
                  const rootBlocked = entry.archiveBlockerCodes.includes('product_root')
                  const useReason = rootBlocked
                    ? 'The product root cannot be placed inside another Assembly.'
                    : !canPlace
                      ? placeDisabledReason ?? 'You do not have permission to place Parts.'
                      : undefined
                  const showCounts = entry.productUsageStatus !== 'redacted'

                  return (
                    <li
                      key={entry.partId}
                      ref={isFocusTarget ? focusTargetRef : undefined}
                      tabIndex={isFocusTarget ? -1 : undefined}
                      aria-current={isFocusTarget ? 'true' : undefined}
                      className={`rounded-xl border bg-background p-4 outline-none ${isFocusTarget
                        ? 'border-primary ring-2 ring-ring/20'
                        : 'border-border'}`}
                    >
                      <div className="flex flex-wrap items-start gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="truncate text-sm font-semibold text-foreground">{entry.name}</h3>
                            <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                              {entry.kind === 'assembly' ? 'Assembly' : 'Part'}
                            </span>
                          </div>
                          <p className="mt-1 text-xs text-muted-foreground">
                            {[entry.partNumber, entry.revisionNumber === null ? null : `Revision ${entry.revisionNumber}`]
                              .filter(Boolean)
                              .join(' · ') || 'No Part number or revision yet'}
                          </p>
                          <p className="mt-2 text-xs font-medium text-foreground">{entry.usageLabel}</p>
                          {showCounts && (
                            <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                              {entry.directUsageCount !== null && (
                                <span>{countLabel(entry.directUsageCount, 'direct use', 'direct uses')}</span>
                              )}
                              {entry.distinctParentCount !== null && (
                                <span>{countLabel(entry.distinctParentCount, 'parent assembly', 'parent assemblies')}</span>
                              )}
                              {entry.productOccurrenceCount !== null && (
                                <span>{countLabel(entry.productOccurrenceCount, 'product appearance', 'product appearances')}</span>
                              )}
                            </div>
                          )}
                        </div>
                      </div>

                      {onUseExisting && (
                        <div className="mt-4 flex flex-wrap gap-2">
                          <button
                            type="button"
                            disabled={Boolean(useReason)}
                            onClick={() => !useReason && onUseExisting(entry.partId)}
                            aria-describedby={useReason ? `catalog-use-reason-${entry.partId}` : undefined}
                            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-semibold text-primary-foreground disabled:cursor-not-allowed disabled:bg-muted"
                          >
                            <PackagePlus className="h-3.5 w-3.5" aria-hidden="true" />
                            Use {entry.name}
                          </button>
                        </div>
                      )}

                      {useReason && onUseExisting && (
                        <p id={`catalog-use-reason-${entry.partId}`} className="mt-2 text-xs text-kyumi-warning-text">
                          {useReason}
                        </p>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </div>

        <DialogFooter showCloseButton className="mx-0 mb-0 rounded-none border-border bg-muted px-5 py-3" />
      </DialogContent>
    </Dialog>
  )
}
