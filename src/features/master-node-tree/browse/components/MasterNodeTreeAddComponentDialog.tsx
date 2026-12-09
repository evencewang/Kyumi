import { Fragment, useId, useRef, type KeyboardEvent, type ReactNode, type RefObject } from 'react'

import { Dialog, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { KyumiButton } from '@/components/ui/kyumi-actions'
import { KyumiMntDialogContent } from '@/components/ui/kyumi-mnt-overlays'
import { KyumiIcon } from '@/design-system'

import { MasterNodeTreeKindGlyph } from './MasterNodeTreeKindGlyph'

interface AddComponentRow {
  key: string
  label: string
  glyph: ReactNode
  enabled: boolean
  /** Why a greyed row is greyed: its title, and heard by a screen reader too. */
  reason: string | null
  run: () => void
}

/**
 * The card's plus opens this (R306): the rail's stack for one parent, on the
 * compact dialog recipe. The title names the node, the muted line its number
 * and revision; three full-width rows in the rail's order with the rail's
 * glyphs, then Cancel, and no explanatory text. The first row takes focus,
 * the arrows move, Enter picks; Escape and a press outside close, and focus
 * returns to the plus.
 */
export function MasterNodeTreeAddComponentDialog({
  canCreate,
  canUseExisting,
  createReason = null,
  meta,
  name,
  onClose,
  onCreate,
  onUseExisting,
  returnFocus,
  useExistingReason = null,
}: {
  canCreate: boolean
  canUseExisting: boolean
  createReason?: string | null
  /** "<number> · Rev <n>", or whichever of the two the node has. */
  meta: string | null
  name: string
  onClose: () => void
  onCreate: (kind: 'part' | 'assembly') => void
  onUseExisting?: () => void
  returnFocus: RefObject<HTMLElement | null>
  useExistingReason?: string | null
}) {
  const reasonId = useId()
  const listRef = useRef<HTMLDivElement>(null)
  const firstRef = useRef<HTMLButtonElement>(null)
  const rows: AddComponentRow[] = [
    {
      key: 'part',
      label: 'New part',
      glyph: <MasterNodeTreeKindGlyph kind="part" />,
      enabled: canCreate,
      reason: canCreate ? null : createReason,
      run: () => onCreate('part'),
    },
    {
      key: 'component',
      label: 'New sub-assembly',
      glyph: <MasterNodeTreeKindGlyph kind="component" />,
      enabled: canCreate,
      reason: canCreate ? null : createReason,
      run: () => onCreate('assembly'),
    },
    ...(onUseExisting ? [{
      key: 'existing',
      label: 'Use existing component',
      glyph: <KyumiIcon name="connector" />,
      enabled: canUseExisting,
      reason: canUseExisting ? null : useExistingReason,
      run: onUseExisting,
    }] : []),
  ]
  const firstEnabled = rows.findIndex((row) => row.enabled)
  const moveFocus = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp'
      && event.key !== 'Home' && event.key !== 'End') return
    const buttons = [...(listRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])]
    if (buttons.length === 0) return
    event.preventDefault()
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
    const next = event.key === 'Home' ? 0
      : event.key === 'End' ? buttons.length - 1
        : event.key === 'ArrowDown' ? (at + 1) % buttons.length
          : (at - 1 + buttons.length) % buttons.length
    buttons[next]?.focus()
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <KyumiMntDialogContent
        className="k-mnt-compact-dialog k-mnt-add-component"
        finalFocus={returnFocus}
        initialFocus={firstEnabled >= 0 ? firstRef : undefined}
        showCloseButton={false}
      >
        <DialogHeader className="k-mnt-compact-dialog__header">
          <DialogTitle className="k-mnt-compact-dialog__title">Add component to {name}</DialogTitle>
          {meta ? (
            <DialogDescription className="k-mnt-compact-dialog__subtitle">{meta}</DialogDescription>
          ) : null}
        </DialogHeader>
        <div
          aria-label={`Add component to ${name}`}
          className="k-mnt-add-component__rows"
          onKeyDown={moveFocus}
          ref={listRef}
          role="group"
        >
          {rows.map((row, index) => (
            <Fragment key={row.key}>
              <button
                aria-describedby={row.reason ? `${reasonId}-${row.key}` : undefined}
                className="k-mnt-add-component__row"
                disabled={!row.enabled}
                onClick={() => {
                  onClose()
                  row.run()
                }}
                ref={index === firstEnabled ? firstRef : undefined}
                title={row.reason ?? undefined}
                type="button"
              >
                <span aria-hidden="true" className="k-mnt-add-component__glyph">{row.glyph}</span>
                <span className="k-mnt-add-component__label">{row.label}</span>
              </button>
              {row.reason ? <span className="sr-only" id={`${reasonId}-${row.key}`}>{row.reason}</span> : null}
            </Fragment>
          ))}
        </div>
        <footer className="k-mnt-compact-dialog__footer">
          <KyumiButton onClick={onClose} variant="ghost">Cancel</KyumiButton>
        </footer>
      </KyumiMntDialogContent>
    </Dialog>
  )
}
