import type { CSSProperties, KeyboardEvent } from 'react'
import { memo, useRef } from 'react'

import { KyumiMenu, KyumiMenuTrigger } from '@/components/ui/kyumi-overlays'
import { KyumiMntMenuContent } from '@/components/ui/kyumi-mnt-overlays'
import { KyumiIcon } from '@/design-system'
import { EMPTY_DISPLAY } from '@/lib/ui-copy'
import { cn } from '@/lib/utils'
import {
  MasterNodeTreeStructureActionItems,
  type MasterNodeTreeActionCapability,
  type MasterNodeTreeActionId,
} from '../../structure-actions'

import type { RailGuideRow } from '../lib/rail-guides'
import type { MasterNodeTreeRailRow as RailRowData } from '../types'
import { MasterNodeTreeKindGlyph } from './MasterNodeTreeKindGlyph'

/**
 * What a row hands back to the Rail. One object for the Rail's life, reading
 * the Rail's latest props through refs, so a row's memo never breaks on a new
 * closure (file 1 2.5).
 */
export interface MasterNodeTreeRailRowHandlers {
  contextMenu: (path: string, anchor: { x: number; y: number }, origin: HTMLElement) => void
  focus: (path: string) => void
  keyDown: (path: string, event: KeyboardEvent<HTMLDivElement>) => void
  register: (path: string, element: HTMLDivElement | null) => void
  runAction: (path: string, action: MasterNodeTreeActionId) => void
  select: (path: string, origin: HTMLElement) => void
  toggle: (path: string) => void
}

export interface MasterNodeTreeRailRowProps {
  /** The row's shown ⋯ actions as one string (id and label), or null: no ⋯. */
  actionsKey: string | null
  /** The actions the ⋯ lists; read when the row renders, never compared. */
  actions: readonly MasterNodeTreeActionCapability[]
  density: 'baseline' | 'compact'
  /** A row growing in (M2): clips vertically until its height lands. */
  entering: boolean
  guide: RailGuideRow
  handlers: MasterNodeTreeRailRowHandlers
  row: RailRowData
  showKindGlyphs: boolean
  showRevisions: boolean
  /** The roving Tab stop. */
  tabStop: boolean
}

function sameRow(a: RailRowData, b: RailRowData): boolean {
  return a === b || (
    a.occurrence.occurrencePath === b.occurrence.occurrencePath
    && a.occurrence.parentOccurrencePath === b.occurrence.parentOccurrencePath
    && a.occurrence.usageId === b.occurrence.usageId
    && a.level === b.level
    && a.expanded === b.expanded
    && a.hasChildren === b.hasChildren
    && a.selected === b.selected
    && a.containsSelectedDescendant === b.containsSelectedDescendant
    && a.accessibleLabel === b.accessibleLabel
    && a.nodeKind === b.nodeKind
    && a.reuseCount === b.reuseCount
    && a.reuseIndex === b.reuseIndex
    && a.revisionNumber === b.revisionNumber
    && a.definition.partId === b.definition.partId
    && a.definition.name === b.definition.name
    && a.definition.partNumber === b.definition.partNumber
    && a.definition.kind === b.definition.kind
    && a.definition.currentReleaseId === b.definition.currentReleaseId
    && a.definition.revisionNumber === b.definition.revisionNumber
  )
}

/** Primitives only: the row objects are rebuilt on every selection. */
function sameProps(a: MasterNodeTreeRailRowProps, b: MasterNodeTreeRailRowProps): boolean {
  return a.actionsKey === b.actionsKey
    && a.density === b.density
    && a.entering === b.entering
    && a.guide.key === b.guide.key
    && a.guide.litDepth === b.guide.litDepth
    && a.guide.posinset === b.guide.posinset
    && a.guide.setsize === b.guide.setsize
    && a.handlers === b.handlers
    && a.showKindGlyphs === b.showKindGlyphs
    && a.showRevisions === b.showRevisions
    && a.tabStop === b.tabStop
    && sameRow(a.row, b.row)
}

/**
 * One rail row (S3): the fill (`__surface`), the guide pieces, the content,
 * and the ring layer (the row's `::after`, CSS only). The row is never a
 * stacking context; `browse-rail-tree.css` owns every layer.
 */
export const MasterNodeTreeRailRow = memo(function MasterNodeTreeRailRow({
  actions,
  actionsKey,
  density,
  entering,
  guide,
  handlers,
  row,
  showKindGlyphs,
  showRevisions,
  tabStop,
}: MasterNodeTreeRailRowProps) {
  const path = row.occurrence.occurrencePath
  const revisionlessRoot = row.occurrence.parentOccurrencePath === null
    && row.definition.kind === 'assembly'
    && row.definition.currentReleaseId === null
    && row.definition.revisionNumber === null
  const olderRevision = row.revisionNumber != null
    && row.definition.revisionNumber != null
    && row.revisionNumber < row.definition.revisionNumber
  const spoken = revisionlessRoot
    ? row.accessibleLabel.replace('No revision', 'No assembly revision')
    : row.accessibleLabel
  // R342: the mark is a colour, so the label says it in words.
  const accessibleLabel = olderRevision ? `${spoken}, an older revision` : spoken
  const hasRevision = showRevisions
    && (row.revisionNumber != null || revisionlessRoot)
  const revisionLabel = revisionlessRoot
    ? EMPTY_DISPLAY
    : `Rev ${row.revisionNumber}`
  const menuLabel = `Actions for ${accessibleLabel}`
  // Closing the ⋯ menu (Escape, an item, a press outside) gives the focus to
  // the row, not the ⋯ (Y9): Base UI focuses it without scrolling.
  const rowRef = useRef<HTMLDivElement | null>(null)

  return (
    <div
      aria-expanded={row.hasChildren ? row.expanded : undefined}
      aria-label={accessibleLabel}
      aria-level={row.level}
      aria-posinset={guide.posinset}
      aria-selected={row.selected}
      aria-setsize={guide.setsize}
      className="mnt-browse-rail-row"
      data-contains-selected-descendant={row.containsSelectedDescendant}
      data-entering={entering || undefined}
      data-occurrence-path={path}
      data-part-id={row.definition.partId}
      data-reuse-count={row.reuseCount}
      data-reuse-index={row.reuseIndex}
      data-usage-id={row.occurrence.usageId ?? undefined}
      onClick={(event) => {
        if (event.target instanceof Element && event.target.closest('button')) return
        handlers.select(path, event.currentTarget)
      }}
      onContextMenu={(event) => {
        // Right-click never selects (01g): the row wears its hover
        // look while its menu is open, the selection stays where it is.
        event.preventDefault()
        if (event.target instanceof Element && event.target.closest('[role="menu"]')) return
        handlers.contextMenu(path, { x: event.clientX, y: event.clientY }, event.currentTarget)
      }}
      onFocus={() => handlers.focus(path)}
      onKeyDown={(event) => handlers.keyDown(path, event)}
      ref={(element) => {
        rowRef.current = element
        handlers.register(path, element)
      }}
      role="treeitem"
      style={{ '--mnt-rail-level': row.level } as CSSProperties}
      tabIndex={tabStop ? 0 : -1}
    >
      <span aria-hidden="true" className="mnt-browse-rail-row__surface" />
      {guide.pieces.length > 0 ? (
        <span aria-hidden="true" className="mnt-browse-rail-row__guides">
          {guide.pieces.map((piece) => (
            <i
              className="mnt-browse-rail-row__guide"
              data-g={piece.kind}
              data-lit={piece.lit || undefined}
              data-owner={piece.owner}
              data-reach={piece.reach || undefined}
              key={piece.depth}
              style={{ '--rail-depth': piece.depth } as CSSProperties}
            />
          ))}
        </span>
      ) : null}
      <span aria-hidden="true" className="mnt-browse-rail-row__indent" />

      {row.hasChildren ? (
        <button
          aria-label={`${row.expanded ? 'Collapse' : 'Expand'} ${accessibleLabel}`}
          className="mnt-browse-rail-row__disclosure"
          onClick={() => handlers.toggle(path)}
          tabIndex={-1}
          type="button"
        >
          <KyumiIcon
            className={cn(row.expanded && 'is-expanded')}
            name="chevron"
          />
        </button>
      ) : (
        <span aria-hidden="true" className="mnt-browse-rail-row__leaf" />
      )}

      {showKindGlyphs ? (
        <MasterNodeTreeKindGlyph
          className="mnt-browse-rail-row__kind"
          kind={row.nodeKind}
          labelled
        />
      ) : null}
      <span className="mnt-browse-rail-row__identity">
        <span className="mnt-browse-rail-row__name">
          {row.definition.name}
        </span>
        {density === 'baseline'
          && (row.definition.partNumber || hasRevision) ? (
          <span className="mnt-browse-rail-row__metadata">
            {row.definition.partNumber ? (
              <span className="mnt-browse-rail-row__number">
                {row.definition.partNumber}
              </span>
            ) : null}
            {hasRevision ? (
              <span
                aria-label={revisionlessRoot ? 'No assembly revision' : undefined}
                className="mnt-browse-rail-row__revision"
                data-stale={olderRevision ? true : undefined}
              >
                {revisionLabel}
              </span>
            ) : null}
          </span>
        ) : null}
      </span>
      {density === 'compact' && hasRevision ? (
        <span
          aria-label={revisionlessRoot ? 'No assembly revision' : undefined}
          className="mnt-browse-rail-row__revision mnt-browse-rail-row__revision--text"
          data-stale={olderRevision ? true : undefined}
        >
          {revisionLabel}
        </span>
      ) : null}

      {actionsKey !== null ? (
        <KyumiMenu>
          <KyumiMenuTrigger
            aria-label={menuLabel}
            aria-haspopup="menu"
            className="mnt-browse-rail-row__actions"
            // Not a Tab stop (Y8): Shift+F10 or the menu key on the row
            // reaches the same actions; the tree stays one Tab stop.
            tabIndex={-1}
            type="button"
          >
            <KyumiIcon name="more" />
          </KyumiMenuTrigger>
          <KyumiMntMenuContent aria-label={menuLabel} finalFocus={rowRef}>
            <MasterNodeTreeStructureActionItems
              actions={actions}
              onAction={(action) => handlers.runAction(path, action)}
            />
          </KyumiMntMenuContent>
        </KyumiMenu>
      ) : null}
    </div>
  )
}, sameProps)
