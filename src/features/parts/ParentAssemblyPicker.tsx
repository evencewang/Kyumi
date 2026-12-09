import { useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type Ref } from 'react'

import { KyumiButton } from '@/components/ui/kyumi-actions'
import { KyumiFieldSlot } from '@/components/ui/kyumi-forms'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { KyumiIcon } from '@/design-system'
import { cn } from '@/lib/utils'

import type { ManualReuseDestinationCandidate } from './lib/manual-reuse-destination-eligibility'
import type { StructureReadDefinition, StructureReadUsage } from './lib/occurrences'
import {
  parentAssemblyLabel,
  parentAssemblyMatches,
  parentAssemblyRows,
} from './lib/parent-assembly-rows'

/** What the trigger reads before a parent is picked (R338). */
const PARENT_PROMPT = 'Choose an assembly'

/**
 * Parent assembly (R335, R338): the project's masters and sub-assemblies in an
 * indented tree inside the field's own menu, searchable by name and number.
 * The pick leaves through `onChange`; the window decides what a missing one
 * means. A candidate the tree cannot take reads disabled with its reason,
 * as the old picker drew it.
 *
 * Keyboard: the search takes focus on open, the arrows rove the enabled rows,
 * Enter picks and closes, and Escape closes the menu and nothing above it.
 */
export function ParentAssemblyPicker({
  value,
  onChange,
  candidates,
  definitions,
  usages = [],
  rootPartId,
  disabled = false,
  onOpenChange,
  error,
  triggerRef,
}: {
  value: string
  onChange: (partId: string) => void
  candidates: readonly ManualReuseDestinationCandidate[]
  definitions: readonly StructureReadDefinition[]
  usages?: readonly StructureReadUsage[]
  rootPartId?: string
  disabled?: boolean
  /** The window hears the menu open, so Escape cannot reach its own dismiss. */
  onOpenChange?: (open: boolean) => void
  /** The field's error line (G4A): the trigger reads invalid and names it. */
  error?: string | null
  /** The trigger, for a window that moves focus to the first problem. */
  triggerRef?: Ref<HTMLButtonElement>
}) {
  const labelId = useId()
  const errorId = useId()
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const rows = useMemo(() => parentAssemblyRows({
    candidates, definitions, usages, rootPartId,
  }), [candidates, definitions, rootPartId, usages])
  const query = search.trim().toLowerCase()
  const shown = rows.filter((row) => parentAssemblyMatches(row, query))
  const selected = rows.find((row) => row.partId === value) ?? null

  const change = (next: boolean) => {
    setOpen(next)
    onOpenChange?.(next)
    if (!next) setSearch('')
  }

  const pick = (partId: string) => {
    onChange(partId)
    change(false)
  }

  const options = () => (
    [...(listRef.current?.querySelectorAll<HTMLButtonElement>('button[role="option"]:not(:disabled)') ?? [])]
  )

  const focusOption = (index: number) => {
    const all = options()
    if (all.length === 0) return
    const target = all[Math.max(0, Math.min(index, all.length - 1))]
    target?.focus()
  }

  const moveFromRow = (event: KeyboardEvent<HTMLButtonElement>, partId: string) => {
    const all = options()
    const here = all.indexOf(event.currentTarget)
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      focusOption(here + 1)
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (here <= 0) searchRef.current?.focus()
      else focusOption(here - 1)
      return
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      focusOption(event.key === 'Home' ? 0 : all.length - 1)
      return
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      pick(partId)
      return
    }
    // Typing carries on in the search, where the words go.
    if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault()
      setSearch(`${search}${event.key}`)
      searchRef.current?.focus()
    }
  }

  return (
    <div className="k-mnt-uprev-dialog__field k-create-window__parent">
      <span className="k-mnt-uprev-dialog__label" id={labelId}>Parent assembly</span>
      <Popover onOpenChange={change} open={open}>
        <PopoverTrigger
          aria-describedby={error ? errorId : undefined}
          aria-invalid={error ? true : undefined}
          aria-labelledby={labelId}
          className="k-create-window__parent-trigger"
          disabled={disabled}
          ref={triggerRef}
          type="button"
        >
          <KyumiIcon aria-hidden="true" className="k-create-window__parent-glyph" name="assembly" />
          {/* Nothing picked yet (R338): the value reads as a prompt, and the
              trigger keeps the field's label as its own name. */}
          <span className={cn('k-create-window__parent-value', !selected && 'is-empty')}>
            {selected ? parentAssemblyLabel(selected) : PARENT_PROMPT}
          </span>
          <KyumiIcon aria-hidden="true" className="k-create-window__parent-chevron" name="chevron" />
        </PopoverTrigger>
        <PopoverContent
          align="start"
          className="k-create-window__parent-menu"
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return
            // The menu closes, and the window's own dismiss never hears it.
            event.stopPropagation()
            change(false)
          }}
          positionerClassName="k-mnt-v1-9 k-mnt-uprev-popover"
          side="bottom"
          sideOffset={6}
        >
          <div className="k-create-window__parent-find">
            <KyumiIcon
              aria-hidden="true"
              className="k-create-window__parent-find-glyph"
              name="search"
            />
            <input
              aria-label="Search assemblies"
              autoFocus
              className="k-mnt-uprev-dialog__input k-create-window__parent-search"
              onChange={(event) => setSearch(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'ArrowDown') {
                  event.preventDefault()
                  focusOption(0)
                }
              }}
              placeholder="Search assemblies"
              ref={searchRef}
              value={search}
            />
          </div>
          <div
            aria-label="Assemblies"
            className="k-create-window__parent-list"
            ref={listRef}
            role="listbox"
          >
            {shown.map((row) => (
              <button
                aria-selected={row.partId === value}
                className={cn('k-create-window__parent-row', row.partId === value && 'is-selected')}
                data-depth={row.depth}
                disabled={!row.eligible}
                key={row.partId}
                onClick={() => pick(row.partId)}
                onKeyDown={(event) => moveFromRow(event, row.partId)}
                role="option"
                style={{ '--k-parent-depth': row.depth } as CSSProperties}
                tabIndex={-1}
                title={row.disabledReason}
                type="button"
              >
                <KyumiIcon aria-hidden="true" className="k-create-window__parent-glyph" name="assembly" />
                <span className="k-create-window__parent-text">
                  <span className="k-create-window__parent-name">{row.name}</span>
                  {row.partNumber ? (
                    <span className="k-create-window__parent-number">{row.partNumber}</span>
                  ) : null}
                </span>
              </button>
            ))}
          </div>
          {query && shown.length > 0 ? (
            <p className="k-create-window__parent-count">
              {shown.length === 1 ? '1 assembly matches' : `${shown.length} assemblies match`}
            </p>
          ) : null}
          {query && shown.length === 0 ? (
            <div className="k-create-window__parent-empty">
              <span>No assembly matches {search.trim()}</span>
              <KyumiButton onClick={() => { setSearch(''); searchRef.current?.focus() }} variant="secondary">
                Clear search
              </KyumiButton>
            </div>
          ) : null}
        </PopoverContent>
      </Popover>
      <KyumiFieldSlot error={error} id={errorId} />
    </div>
  )
}
