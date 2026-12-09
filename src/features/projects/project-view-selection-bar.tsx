import { useEffect, useState } from 'react'

import { KyumiIcon } from '@/design-system'

import type { ProjectViewGroup } from './project-view-model'

type BulkLayer = 'move' | 'more' | 'more-move' | null

function projectWord(count: number) {
  return count === 1 ? 'project' : 'projects'
}

export function ProjectViewSelectionBar({
  allScopedSelected,
  busy,
  canCreateGroup,
  canSelectAll,
  groups,
  onArchive,
  onClear,
  onDelete,
  onMoveToGroup,
  onNewGroup,
  onSelectAll,
  paged,
  scopedCount,
  selectedCount,
  selectedIds,
  toastVisible,
}: {
  allScopedSelected: boolean
  busy: boolean
  canCreateGroup: boolean
  canSelectAll: boolean
  groups: ProjectViewGroup[]
  /** Absent when nothing selected can be archived (every row still importing). */
  onArchive?: () => void
  onClear: () => void
  onDelete: () => void
  onMoveToGroup: (group: ProjectViewGroup) => void
  onNewGroup: () => void
  onSelectAll: () => void
  paged: boolean
  scopedCount: number
  selectedCount: number
  selectedIds: ReadonlySet<string>
  toastVisible: boolean
}) {
  const [layer, setLayer] = useState<BulkLayer>(null)
  const actionBarVisible = selectedCount >= 2 || (selectedCount >= 1 && paged)
  const barBottom = paged ? 76 : 24
  const toastBottom = actionBarVisible ? barBottom + 42 + 8 : 12
  // D17-14: every bulk-menu row must clear pagination, the raised action bar, and a live toast.
  const menuBottom = Math.max(paged ? 124 : 72, toastVisible ? toastBottom + 40 + 8 : 0)

  useEffect(() => {
    if (!layer) return
    const closeOnPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Element)) return
      if (target.closest('.k-project-view-bulk-menu, [data-project-view-bulk-trigger]')) return
      setLayer(null)
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation()
      setLayer(null)
    }
    document.addEventListener('pointerdown', closeOnPointerDown)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOnPointerDown)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [layer])

  if (!actionBarVisible) return null

  const groupRows = (nested: boolean) => (
    <div
      aria-label="Move to group"
      className={`k-project-view-bulk-menu${nested ? ' is-submenu' : ' is-move'}`}
      role="menu"
      style={{ bottom: menuBottom }}
    >
      {!nested ? <div className="k-project-view-bulk-menu-label">Move {selectedCount} to</div> : null}
      {groups.map((group) => {
        const checked = [...selectedIds].every((id) => group.projectIds.includes(id))
        return (
          <button
            className="k-project-view-bulk-menu-row"
            disabled={busy || !group.canManage}
            key={group.id}
            onClick={() => {
              setLayer(null)
              onMoveToGroup(group)
            }}
            role="menuitem"
            type="button"
          >
            <KyumiIcon aria-hidden="true" name="folder" />
            <span>{group.name}</span>
            <span className="k-project-view-bulk-menu-count">{group.projectIds.length || '0'}</span>
            {checked ? <KyumiIcon aria-hidden="true" className="k-project-view-bulk-menu-check" name="check" /> : null}
          </button>
        )
      })}
      <div className="k-project-view-bulk-menu-separator" role="separator" />
      <button
        className="k-project-view-bulk-menu-row"
        disabled={busy || !canCreateGroup}
        onClick={() => {
          setLayer(null)
          onNewGroup()
        }}
        role="menuitem"
        type="button"
      >
        <KyumiIcon aria-hidden="true" name="plus" />
        <span>New group…</span>
      </button>
    </div>
  )

  return (
    <>
      <div className="k-project-view-selection-bar" data-testid="project-view-selection-bar" style={{ bottom: barBottom }}>
        <span className="k-project-view-selection-label">
          {allScopedSelected ? `All ${selectedCount} selected` : `${selectedCount} selected`}
        </span>
        {canSelectAll ? (
          <button className="k-button k-button--ghost is-select-all" disabled={busy} onClick={onSelectAll} type="button">
            Select all {scopedCount}
          </button>
        ) : null}
        <span className="k-project-view-selection-separator" />
        <button
          className="k-button k-button--ghost"
          data-project-view-bulk-trigger
          disabled={busy}
          onClick={() => setLayer((current) => current === 'move' ? null : 'move')}
          type="button"
        >
          Move to group
        </button>
        {onArchive ? (
          <button className="k-button k-button--ghost" disabled={busy} onClick={onArchive} type="button">Archive</button>
        ) : null}
        <button
          aria-label="More actions"
          className="k-button k-button--ghost k-icon-button"
          data-project-view-bulk-trigger
          disabled={busy}
          onClick={() => setLayer((current) => current === 'more' || current === 'more-move' ? null : 'more')}
          title="More actions"
          type="button"
        >
          <KyumiIcon name="more" />
        </button>
        <span className="k-project-view-selection-separator" />
        <button
          aria-label="Clear selection"
          className="k-button k-button--ghost k-icon-button"
          disabled={busy}
          onClick={onClear}
          type="button"
        >
          <KyumiIcon name="close" />
        </button>
      </div>

      {layer === 'move' ? groupRows(false) : null}
      {layer === 'more' || layer === 'more-move' ? (
        <div aria-label="More actions" className="k-project-view-bulk-menu is-more" role="menu" style={{ bottom: menuBottom }}>
          <button
            aria-expanded={layer === 'more-move'}
            className="k-project-view-bulk-menu-row"
            data-project-view-bulk-trigger
            disabled={busy}
            onClick={() => setLayer((current) => current === 'more-move' ? 'more' : 'more-move')}
            role="menuitem"
            type="button"
          >
            <span>Move to group</span>
            <span className="k-project-view-bulk-menu-disclosure">
              <KyumiIcon aria-hidden="true" name="chevron" />
            </span>
          </button>
          {onArchive ? (
            <button className="k-project-view-bulk-menu-row" disabled={busy} onClick={() => { setLayer(null); onArchive() }} role="menuitem" type="button">Archive</button>
          ) : null}
          <div className="k-project-view-bulk-menu-separator" role="separator" />
          <button className="k-project-view-bulk-menu-row is-danger" disabled={busy} onClick={() => { setLayer(null); onDelete() }} role="menuitem" type="button">
            Delete {selectedCount} {projectWord(selectedCount)}
          </button>
        </div>
      ) : null}
      {layer === 'more-move' ? groupRows(true) : null}
    </>
  )
}
