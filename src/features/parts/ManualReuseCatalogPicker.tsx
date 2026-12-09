import { Check, ChevronDown } from 'lucide-react'

import { KyumiButton } from '@/components/ui/kyumi-actions'
import { KyumiMntMenuContent } from '@/components/ui/kyumi-mnt-overlays'
import { KyumiMenu, KyumiMenuItem, KyumiMenuTrigger } from '@/components/ui/kyumi-overlays'

import type { ExistingComponentRow, RevisionChoice } from './lib/existing-component-rows'

/**
 * The selected row's small choice: Latest, then each released revision (R255),
 * on the rail trigger's secondary button, opening down so the search it answers
 * stays in view (it covers the foot while open).
 */
function RowRevisionChoice({
  name,
  revisions,
  value,
  disabled,
  onChange,
}: {
  name: string
  revisions: readonly RevisionChoice[]
  value: string | null
  disabled: boolean
  onChange: (releaseNodeId: string | null) => void
}) {
  const current = revisions.find((revision) => revision.releaseNodeId === value)
  return (
    <KyumiMenu>
      <KyumiMenuTrigger
        aria-label={`Revision of ${name}`}
        disabled={disabled}
        render={<KyumiButton variant="secondary" />}
      >
        {current?.label ?? 'Latest'}
        <ChevronDown aria-hidden="true" />
      </KyumiMenuTrigger>
      {/* Opens down, over the foot while it is open, so the search it
          answers stays in sight (wave 1 walk item 7); it flips up only when
          there is no room below. */}
      <KyumiMntMenuContent align="end" side="bottom">
        {[{ releaseNodeId: null, label: 'Latest' }, ...revisions].map((choice) => (
          <KyumiMenuItem key={choice.releaseNodeId ?? 'latest'} onClick={() => onChange(choice.releaseNodeId)}>
            <span>{choice.label}</span>
            <Check
              aria-hidden="true"
              className="k-mnt-pick-list__check"
              data-visible={choice.releaseNodeId === value || undefined}
            />
          </KyumiMenuItem>
        ))}
      </KyumiMntMenuContent>
    </KyumiMenu>
  )
}

/**
 * Use existing component's list (R219, R255): each row is the name with
 * "FR-112 · Rev 2 · in Frame Weldment"; the selected row gains the revision
 * choice. Nothing found reads "No part matches.".
 */
export function ManualReuseCatalogPicker({
  rows,
  selectedPartId,
  pinnedReleaseNodeId,
  disabled,
  onSelect,
  onPin,
}: {
  rows: readonly ExistingComponentRow[]
  selectedPartId: string | null
  pinnedReleaseNodeId: string | null
  disabled: boolean
  onSelect: (partId: string) => void
  onPin: (releaseNodeId: string | null) => void
}) {
  if (rows.length === 0) return <p className="k-mnt-pick-list__empty">No part matches.</p>
  return (
    <ul aria-label="Parts" className="k-mnt-pick-list">
      {rows.map((row) => {
        const selected = row.definition.partId === selectedPartId
        return (
          <li className="k-mnt-pick-list__row" data-selected={selected || undefined} key={row.definition.partId}>
            <button
              aria-pressed={selected}
              className="k-mnt-pick-list__pick"
              disabled={disabled}
              onClick={() => onSelect(row.definition.partId)}
              type="button"
            >
              <span className="k-mnt-pick-list__name">{row.definition.name}</span>
              {row.meta ? (
                <span className="k-mnt-pick-list__meta" title={row.parentsTitle}>{row.meta}</span>
              ) : null}
            </button>
            {selected ? (
              <RowRevisionChoice
                disabled={disabled}
                name={row.definition.name}
                onChange={onPin}
                revisions={row.revisions}
                value={pinnedReleaseNodeId}
              />
            ) : null}
          </li>
        )
      })}
    </ul>
  )
}
