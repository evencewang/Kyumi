import { useRef, useState } from 'react'
import { Menu as MenuPrimitive } from '@base-ui/react/menu'
import { Loader2, MoreHorizontal, Pencil } from 'lucide-react'

import { KyumiIcon } from '@/design-system'
import { KyumiButton } from '@/components/ui/kyumi-actions'
import { ENTER_KEYCAP, KyumiFieldSlot, pressPrimaryOnEnter } from '@/components/ui/kyumi-forms'

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

export function ProjectRowActions({
  projectName,
  canRename,
  canDelete,
  onRename,
  onDelete,
  archived = false,
  importing = false,
  onArchive,
  onCancelImport,
  onProperties,
  onMoveToGroup,
  groupOptions,
  onAddToGroup,
  onCreateGroup,
  onShowParts,
  onOpen,
  menuSideOffset = 11,
}: {
  projectName: string
  canRename: boolean
  canDelete: boolean
  onRename: () => void
  onDelete: () => void
  archived?: boolean
  /** A new project whose STEP is still importing (R292). */
  importing?: boolean
  onArchive?: () => void
  onCancelImport?: () => void
  onProperties?: () => void
  onMoveToGroup?: () => void
  groupOptions?: Array<{ id: string; name: string; count: number; checked: boolean; canManage: boolean }>
  onAddToGroup?: (groupId: string) => void
  onCreateGroup?: () => void
  onShowParts?: () => void
  onOpen?: () => void
  menuSideOffset?: number
}) {
  const [contextAnchor, setContextAnchor] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const skipFinalFocus = useRef(false)
  if (!onOpen && !canRename && !canDelete && !onProperties && !onMoveToGroup && !groupOptions && !onShowParts) return null

  const item = (label: string, action?: () => void, options: { danger?: boolean; disclosure?: boolean; skipReturnFocus?: boolean } = {}) => (
    <DropdownMenuItem
      className={`k-menu__item k-project-view-row-menu-item${options.danger ? ' s-danger' : ''}`}
      disabled={!action}
      onClickCapture={() => {
        if (action) skipFinalFocus.current = options.skipReturnFocus ?? false
      }}
      onClick={() => {
        if (!action) return
        action()
      }}
      onPointerDownCapture={() => {
        if (action) skipFinalFocus.current = options.skipReturnFocus ?? false
      }}
    >
      {label}
      {options.disclosure ? <KyumiIcon aria-hidden="true" className="k-project-view-menu-chevron" name="chevron" /> : null}
    </DropdownMenuItem>
  )

  return (
    <div
      className="relative z-[2] flex items-center justify-end"
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <DropdownMenu onOpenChange={setMenuOpen} open={menuOpen}>
        <DropdownMenuTrigger
          aria-label={`Actions for ${projectName}`}
          data-project-menu-trigger={projectName}
          onClick={() => {
            skipFinalFocus.current = false
            setContextAnchor(false)
          }}
          title={`Actions for ${projectName}`}
          className="k-project-view-row-menu-trigger"
        >
          <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuTrigger
          aria-hidden="true"
          className="k-project-view-row-context-trigger"
          data-project-context-trigger=""
          onClick={() => {
            skipFinalFocus.current = false
            setContextAnchor(true)
          }}
          tabIndex={-1}
        />
        <DropdownMenuContent
          align={contextAnchor ? 'start' : 'end'}
          alignOffset={contextAnchor ? 0 : -1}
          arrowPadding={contextAnchor ? 0 : undefined}
          className="k-menu k-project-view-row-menu"
          data-project-menu={projectName}
          finalFocus={() => !skipFinalFocus.current}
          sideOffset={contextAnchor ? 0 : menuSideOffset}
        >
          {importing ? (
            <>
              {item('Open', onOpen)}
              {onCancelImport ? item('Cancel import', onCancelImport) : null}
              {canDelete ? (
                <>
                  <DropdownMenuSeparator className="k-project-view-menu-separator" />
                  {item('Delete project', onDelete, { danger: true })}
                </>
              ) : null}
            </>
          ) : archived ? (
            <>
              {item('Open', onOpen)}
              {item('Restore', onArchive)}
              <DropdownMenuSeparator className="k-project-view-menu-separator" />
              {item('Delete project', canDelete ? onDelete : undefined, { danger: canDelete })}
            </>
          ) : (
            <>
              {item('Open', onOpen)}
              {item('Rename', canRename ? onRename : undefined, { skipReturnFocus: true })}
              {item('Project properties', onProperties)}
              <DropdownMenuSeparator className="k-project-view-menu-separator" />
              {groupOptions ? (
                <MenuPrimitive.SubmenuRoot>
                  <MenuPrimitive.SubmenuTrigger className="k-menu__item k-project-view-row-menu-item">
                    Move to group
                    <KyumiIcon aria-hidden="true" className="k-project-view-menu-chevron" name="chevron" />
                  </MenuPrimitive.SubmenuTrigger>
                  <DropdownMenuContent
                    align="start"
                    alignOffset={-4}
                    className="k-menu k-project-view-group-submenu"
                    onKeyDownCapture={(event) => {
                      if (event.key !== 'Escape') return
                      event.preventDefault()
                      event.stopPropagation()
                      setMenuOpen(false)
                    }}
                    side="right"
                    sideOffset={2}
                  >
                    {groupOptions.map((group) => (
                      <DropdownMenuItem
                        className="k-menu__item k-project-view-group-submenu-item"
                        disabled={!group.canManage}
                        key={group.id}
                        onClick={() => {
                          if (!group.checked) onAddToGroup?.(group.id)
                        }}
                      >
                        <KyumiIcon aria-hidden="true" name="folder" />
                        <span className="k-project-view-group-submenu-name">{group.name}</span>
                        <span className="k-project-view-group-submenu-count">{group.count}</span>
                        {group.checked ? <span className="k-project-view-group-submenu-check" aria-hidden="true"><KyumiIcon name="check" /></span> : null}
                      </DropdownMenuItem>
                    ))}
                    {onCreateGroup ? (
                      <>
                        <DropdownMenuSeparator className="k-project-view-menu-separator" />
                        <DropdownMenuItem
                          className="k-menu__item k-project-view-group-submenu-item"
                          onClick={() => onCreateGroup()}
                          onClickCapture={() => { skipFinalFocus.current = true }}
                          onPointerDownCapture={() => { skipFinalFocus.current = true }}
                        >
                          <KyumiIcon aria-hidden="true" name="plus" />
                          <span className="k-project-view-group-submenu-name">New group…</span>
                        </DropdownMenuItem>
                      </>
                    ) : null}
                  </DropdownMenuContent>
                </MenuPrimitive.SubmenuRoot>
              ) : item('Move to group', onMoveToGroup, { disclosure: true })}
              {item('Show parts', onShowParts)}
              {item('Archive', onArchive)}
              <DropdownMenuSeparator className="k-project-view-menu-separator" />
              {canDelete
                ? item('Delete project', onDelete, { danger: true })
                : item('Delete is the owner’s')}
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

export function ProjectRenameDialog({
  projectName,
  isPending,
  error,
  onConfirm,
  onClose,
}: {
  projectName: string
  isPending: boolean
  error: string | null
  onConfirm: (name: string) => void
  onClose: () => void
}) {
  const [name, setName] = useState(projectName)
  const trimmedName = name.trim()
  const ready = trimmedName.length > 0 && trimmedName !== projectName.trim()

  const confirm = () => {
    if (ready) onConfirm(trimmedName)
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !isPending && onClose()}>
      <DialogContent
        className="overflow-hidden border border-border bg-background p-0 shadow-xl sm:max-w-[460px]"
        onKeyDown={pressPrimaryOnEnter(confirm)}
      >
        <DialogHeader className="gap-1 border-b border-border px-6 py-5 pr-12 text-left">
          <DialogTitle className="flex items-center gap-2 text-xl font-semibold tracking-[-0.02em] text-foreground">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent text-primary">
              <Pencil className="h-4 w-4" aria-hidden="true" />
            </span>
            Rename project
          </DialogTitle>
          <DialogDescription className="pl-10 text-xs leading-relaxed text-muted-foreground">
            Choose a clear name your team will recognize.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 p-6">
          <div className="k-field">
            <label className="k-field__label" htmlFor="project-rename-name">Project name</label>
            <input
              aria-describedby={error ? 'project-rename-name-line' : undefined}
              aria-invalid={error ? true : undefined}
              autoComplete="off"
              autoFocus
              className="k-input w-full"
              disabled={isPending}
              id="project-rename-name"
              maxLength={200}
              onChange={(event) => setName(event.target.value)}
              type="text"
              value={name}
            />
            <KyumiFieldSlot error={error} id="project-rename-name-line" />
          </div>
        </div>

        <DialogFooter className="m-0 rounded-none border-t border-border bg-muted px-6 py-4">
          <KyumiButton disabled={isPending} onClick={onClose} type="button" variant="ghost">Cancel</KyumiButton>
          {/* Rename ends with the Enter key (EKB). */}
          <KyumiButton
            aria-keyshortcuts="Enter"
            disabled={isPending || !ready}
            onClick={confirm}
            type="button"
            variant="primary"
          >
            {isPending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            <span>Rename project</span>
            <span aria-hidden="true" className="k-button-key">{ENTER_KEYCAP}</span>
          </KyumiButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
