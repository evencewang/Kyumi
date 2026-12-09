import { Fragment } from 'react'

import { KyumiMenuItem, KyumiMenuSeparator } from '@/components/ui/kyumi-overlays'
import { KyumiIcon } from '@/design-system'

import { masterNodeTreeStructureGlyph } from '../browse/lib/node-menu'
import { masterNodeTreeShownActions } from './projection'
import type { MasterNodeTreeActionCapability, MasterNodeTreeActionId } from './types'

/**
 * The ⋯ menus' structure rows (rail row, side card) in the right-click look
 * (01g ref 3): a glyph on every row, rows that would not run hidden rather
 * than greyed, and Remove… last, after a rule, in red.
 */
export function MasterNodeTreeStructureActionItems({
  actions,
  leadingRule = false,
  onAction,
}: {
  actions: readonly MasterNodeTreeActionCapability[]
  /** A rule above the rows, for a menu with rows of its own before them. */
  leadingRule?: boolean
  onAction: (action: MasterNodeTreeActionId) => void
}) {
  const usable = masterNodeTreeShownActions(actions)
  const rows = usable.filter((action) => action.id !== 'remove-occurrence')
  const remove = usable.find((action) => action.id === 'remove-occurrence')
  const row = (action: MasterNodeTreeActionCapability, danger = false) => (
    <KyumiMenuItem
      className="w-full text-left whitespace-nowrap k-mnt-menu-row"
      data-tone={danger ? 'danger' : undefined}
      nativeButton
      onClick={() => onAction(action.id)}
      render={<button type="button" />}
    >
      <KyumiIcon className="k-mnt-menu-row__glyph" name={masterNodeTreeStructureGlyph(action.id)} />
      <span>{action.label}</span>
    </KyumiMenuItem>
  )
  return (
    <>
      {leadingRule && usable.length > 0 ? <KyumiMenuSeparator className="k-mnt-menu-rule" /> : null}
      {rows.map((action) => <Fragment key={action.id}>{row(action)}</Fragment>)}
      {remove ? (
        <>
          {rows.length > 0 ? <KyumiMenuSeparator className="k-mnt-menu-rule" /> : null}
          {row(remove, true)}
        </>
      ) : null}
    </>
  )
}
