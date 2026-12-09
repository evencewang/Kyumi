import type {
  KeyboardEvent as ReactKeyboardEvent,
  ReactNode,
  RefObject,
} from 'react'

import {
  KyumiDialog,
  KyumiDialogDescription,
  KyumiDialogTitle,
} from '@/components/ui/kyumi-overlays'
import { KyumiMntDialogContent } from '@/components/ui/kyumi-mnt-overlays'

const DRAWER_FOCUSABLE = [
  'button:not([disabled]):not([tabindex="-1"])',
  'input:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ')

function trapDrawerTab(event: ReactKeyboardEvent<HTMLDivElement>) {
  if (event.key !== 'Tab') return
  const focusable = Array.from(
    event.currentTarget.querySelectorAll<HTMLElement>(DRAWER_FOCUSABLE),
  ).filter((element) => !element.hasAttribute('data-base-ui-focus-guard'))
  const first = focusable[0]
  const last = focusable.at(-1)
  if (!first || !last) return
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault()
    first.focus()
  }
}

interface MasterNodeTreeStructureDrawerProps {
  isNarrow: boolean
  onClose: () => void
  onOpen: () => void
  open: boolean
  rail: ReactNode
  triggerRef: RefObject<HTMLButtonElement | null>
}

export function MasterNodeTreeStructureDrawer({
  isNarrow,
  onClose,
  onOpen,
  open,
  rail,
  triggerRef,
}: MasterNodeTreeStructureDrawerProps) {
  return (
    <KyumiDialog
      onOpenChange={(nextOpen) => {
        if (nextOpen) onOpen()
        else {
          onClose()
          queueMicrotask(() => triggerRef.current?.focus())
        }
      }}
      open={open}
    >
      <KyumiMntDialogContent
        aria-label="Project structure"
        aria-modal="true"
        className="mnt-browse-rail--drawer"
        onKeyDown={trapDrawerTab}
        overlayClassName="mnt-browse-drawer__overlay"
        showCloseButton
      >
        <KyumiDialogTitle className="sr-only">Project structure</KyumiDialogTitle>
        <KyumiDialogDescription className="sr-only">
          Browse and select exact project occurrences.
        </KyumiDialogDescription>
        {isNarrow ? rail : null}
      </KyumiMntDialogContent>
    </KyumiDialog>
  )
}
