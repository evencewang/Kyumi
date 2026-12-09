import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, ReactNode } from 'react'
import { ChevronDown, Paperclip, Send, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { avatarColorFor, initialsFor } from '@/lib/author-utils'
import { compactRelativeTime } from '@/lib/format-time'
import { priorityColor, priorityLabel } from '@/components/workspace/constants'
import { CommentPopover } from '@/components/workspace/CommentPopover'
import { useCommentPopoverUserSized } from '@/components/workspace/comment-popover-context'
import { EditableTitle } from '@/components/workspace/EditableTitle'
import { ThreadMessageRow } from './ThreadMessageRow'
import { ThreadComposer } from './ThreadComposer'
import { DfmPriorityMenu } from './DfmComposerMenus'
import { DfmThreadFooter } from './DfmThreadFooter'
import { useConfirm } from '@/hooks/use-confirm'
import {
  getThreadAttachmentUrl,
  useAddThreadAttachments,
  useRenameDfmItem,
  useTransitionDfmThreadStatus,
  useUpdateDfmItemPriority,
} from './use-dfm-items'
import { useAuth } from '@/hooks/use-auth'
import { useProfile } from '@/hooks/use-profile'
import {
  DisabledReasonTooltip,
  issueCloseRefusal,
  projectPermissionErrorMessage,
  THREAD_BODY_MAX_LENGTH,
  validateThreadAttachmentFiles,
} from '@/features/_shared'
import type { DfmAttachment, DfmComment, DfmItem } from '@/types'

interface StatusMutation {
  mutateAsync: (args: { itemId: string; projectId: string; status: 'open' | 'resolved' }) => Promise<unknown>
  isPending: boolean
}

interface CommentMutation {
  mutateAsync: (args: { threadId: string; projectId: string; body: string; operationId: string }) => Promise<unknown>
  isPending: boolean
}

interface DfmItemCommentPopoverProps {
  item: DfmItem
  pinX: number
  pinY: number
  projectId: string | undefined
  updateItemStatus: StatusMutation
  addDfmComment: CommentMutation
  handleDeleteDfmItem: (itemId: string) => void
  onClose: () => void
  zoom?: number
  anchorHalfWidth?: number
  anchorHalfHeight?: number
  readOnly?: boolean
  readOnlyMessage?: string
  /** Whether the current user (pin creator or project owner) may rename the title. */
  canEditTitle?: boolean
  /** Whether the current user may move this pin's anchor (same gate as balloon-drag). */
  canReposition?: boolean
  /** Explanation shown while repositioning is unavailable. */
  repositionDisabledReason?: string
  /** Whether the current user may delete the thread. */
  canDelete: boolean
  /** Explanation shown while deletion is unavailable. */
  deleteDisabledReason?: string
  /** Begin repositioning this pin's anchor: closes the popover, shows the placement banner. */
  onReposition?: () => void
  /** Remove a failed optimistic pin from the canvas. */
  onDismissPendingPin?: (tempId: string) => void
  /**
   * When provided (2D only), the footer GD&T button swaps the footer for the
   * injected symbol picker; `close` returns it to normal. Absent (the 3D
   * viewer), the button renders as a disabled placeholder.
   */
  renderGdtPicker?: (close: () => void) => ReactNode
  /** Prevent close while an injected, non-abortable save is in flight. */
  closeDisabled?: boolean
}

type PopoverMenu = 'priority'

/**
 * Must render inside CommentPopover's body to read the user-sized context:
 * the fixed max-h-60 cap applies at the default size, but once the user drags
 * the popover bigger the list flex-grows so added height shows more thread.
 */
function ThreadMessages({ children }: { children: ReactNode }) {
  const userSized = useCommentPopoverUserSized()
  return (
    <div className={cn('overflow-y-auto', userSized ? 'min-h-0 flex-1' : 'max-h-60')}>
      {children}
    </div>
  )
}

/**
 * Comment thread popover in the "Tightened Bar" language: meta bar
 * (author / priority), title + description block, replies, reply row,
 * and a footer toolbar (markup / attach / reposition + Resolve).
 */
export function DfmItemCommentPopover({
  item,
  pinX,
  pinY,
  projectId,
  updateItemStatus,
  addDfmComment,
  handleDeleteDfmItem,
  onClose,
  zoom,
  anchorHalfWidth,
  anchorHalfHeight,
  readOnly = false,
  readOnlyMessage = "You can view this project, but you can't change comments.",
  canEditTitle = false,
  canReposition = false,
  repositionDisabledReason,
  canDelete,
  deleteDisabledReason,
  onReposition,
  onDismissPendingPin,
  renderGdtPicker,
  closeDisabled = false,
}: DfmItemCommentPopoverProps) {
  const [gdtPickerOpen, setGdtPickerOpen] = useState(false)
  const confirm = useConfirm()
  const updatePriority = useUpdateDfmItemPriority()
  const renameDfmItem = useRenameDfmItem()
  const addThreadAttachments = useAddThreadAttachments()
  const transitionStatus = useTransitionDfmThreadStatus()
  const { user } = useAuth()
  const { displayName } = useProfile()
  const [actionPending, setActionPending] = useState(false)
  const [openMenu, setOpenMenu] = useState<PopoverMenu | null>(null)
  const statusActionInFlightRef = useRef(false)
  const statusOperations = useRef(new Map<string, {
    operationId: string
    messageBody: string
    targetStatus: 'open' | 'resolved'
  }>())

  useEffect(() => {
    for (const action of ['resolve', 'reopen'] as const) {
      const operationKey = `${item.id}:${action}`
      const operation = statusOperations.current.get(operationKey)
      if (operation?.targetStatus === item.status) {
        statusOperations.current.delete(operationKey)
      }
    }
  }, [item.id, item.status])

  const actorName = displayName || user?.email?.split('@')[0] || 'User'
  const anyPending = actionPending
    || updateItemStatus.isPending
    || addDfmComment.isPending
    || addThreadAttachments.isPending
    || transitionStatus.isPending
    || updatePriority.isPending
  // Priority is locked once an item is resolved - reopen it to change priority again.
  const isResolved = item.status === 'resolved'
  const failedPending = item._pendingStatus === 'failed'
  const pendingFailureReason = 'This comment could not be saved. Dismiss it and try again.'
  const canModify = !!projectId && !readOnly && !failedPending
  let priorityDisabledReason: string | undefined
  if (readOnly) priorityDisabledReason = readOnlyMessage
  else if (failedPending) priorityDisabledReason = pendingFailureReason
  else if (isResolved) priorityDisabledReason = 'Priority is locked after an item is resolved'
  else if (item._issuePin) {
    priorityDisabledReason = 'This Issue uses severity. Change it from the Issue card.'
  }
  const issueSeverity = item._issuePinSeverity
    ? {
        crit: { label: 'Critical', color: 'var(--x-app-sev-critical)' },
        maj: { label: 'Major', color: 'var(--x-app-sev-major)' },
        min: { label: 'Minor', color: 'var(--x-app-sev-minor)' },
      }[item._issuePinSeverity]
    : null
  const priorityErrorMessage = updatePriority.error
    ? projectPermissionErrorMessage(updatePriority.error, 'threads.write', 'Could not update priority.')
    : null

  let deleteControlDisabledReason: string | undefined
  if (readOnly) deleteControlDisabledReason = readOnlyMessage
  else if (failedPending) deleteControlDisabledReason = pendingFailureReason
  else if (!canDelete) deleteControlDisabledReason = deleteDisabledReason

  const rootMessage: DfmComment | null = item.rootComment ?? (item.description ? {
    id: `${item.id}:root`,
    authorName: 'Unknown',
    authorInitials: '?',
    authorColor: '#6B7280',
    authorRoleLabel: undefined,
    body: item.description,
    timestamp: item.createdAt ?? item.updatedAt ?? new Date().toISOString(),
    messageType: 'comment',
  } : null)
  const authorName = rootMessage?.authorName && rootMessage.authorName !== 'Unknown' ? rootMessage.authorName : null

  const toggleMenu = (menu: PopoverMenu) => (event: ReactMouseEvent) => {
    event.stopPropagation()
    setOpenMenu((current) => (current === menu ? null : menu))
  }

  // Escape inside an open menu closes just the menu, not the whole popover.
  const handleMenuKeyDown = (event: ReactKeyboardEvent) => {
    if (event.key === 'Escape' && openMenu) {
      event.stopPropagation()
      setOpenMenu(null)
    }
  }

  const handlePriorityChange = (priority: DfmItem['priority']) => {
    if (!canModify || !projectId || priority === item.priority || isResolved) return
    updatePriority.mutate(
      { itemId: item.id, projectId, priority },
      {
        onSuccess: () => setOpenMenu(null),
        onError: (error) => {
          toast.error(projectPermissionErrorMessage(error, 'threads.write', 'Could not update priority.'))
        },
      },
    )
  }

  const handleRenameTitle = async (next: string) => {
    if (!canModify || !projectId) return
    try {
      await renameDfmItem.mutateAsync({ itemId: item.id, projectId, title: next })
    } catch (error) {
      const message = projectPermissionErrorMessage(error, 'threads.write', 'Could not rename this comment.')
      toast.error(message)
      throw new Error(message) // keep the inline editor open so the edit isn't silently lost
    }
  }

  const handleSendReply = async (text: string, operationId: string) => {
    if (!canModify || !projectId) return
    const body = text.trim()
    if (body.length > THREAD_BODY_MAX_LENGTH) {
      throw new Error(`Replies must be ${THREAD_BODY_MAX_LENGTH.toLocaleString()} characters or fewer.`)
    }
    try {
      await addDfmComment.mutateAsync({ threadId: item.id, body, projectId, operationId })
    } catch (error) {
      throw new Error(projectPermissionErrorMessage(error, 'threads.write', 'Could not send this reply.'))
    }
  }

  const handleAttachFiles = (files: FileList | null) => {
    if (!canModify || !projectId || !files?.length) return
    const nextFiles = Array.from(files)
    const validationError = validateThreadAttachmentFiles(nextFiles, item.attachments?.length ?? 0)
    if (validationError) {
      toast.error(validationError)
      return
    }
    addThreadAttachments.mutate(
      { projectId, threadId: item.id, files: nextFiles },
      {
        onSuccess: () => toast.success('Attachment added.'),
        onError: (error) => toast.error(
          projectPermissionErrorMessage(error, 'threads.write', 'Could not attach the file.'),
        ),
      },
    )
  }

  const openAttachment = async (attachment: DfmAttachment) => {
    try {
      const url = await getThreadAttachmentUrl(attachment.storagePath, attachment.fileName)
      window.open(url, '_blank', 'noopener')
    } catch (error) {
      toast.error(projectPermissionErrorMessage(error, 'threads.read', 'Could not open the attachment.'))
    }
  }

  const handleAction = async (action: 'resolve' | 'reopen') => {
    if (!canModify || !projectId || actionPending || statusActionInFlightRef.current) return

    // "Accept" was removed: it wrote the same `resolved` status as Resolve and
    // differed only in the audit line. Re-introduce it only once an accepted
    // state actually exists in the thread status model.
    const statusMap = { resolve: 'resolved', reopen: 'open' } as const
    const messageMap = {
      resolve: `${actorName} resolved this item`,
      reopen: `${actorName} reopened this item`,
    }
    const targetStatus = statusMap[action]
    const operationKey = `${item.id}:${action}`
    const operation = statusOperations.current.get(operationKey) ?? {
      operationId: crypto.randomUUID(),
      messageBody: messageMap[action],
      targetStatus,
    }
    statusOperations.current.set(operationKey, operation)
    const { messageBody, operationId } = operation
    if (messageBody.length > THREAD_BODY_MAX_LENGTH) {
      toast.error(`Status messages must be ${THREAD_BODY_MAX_LENGTH.toLocaleString()} characters or fewer.`)
      return
    }

    statusActionInFlightRef.current = true
    setActionPending(true)
    try {
      await transitionStatus.mutateAsync({
        threadId: item.id,
        projectId,
        status: targetStatus,
        messageBody,
        operationId,
      })
      statusOperations.current.delete(operationKey)
    } catch (error) {
      toast.error(issueCloseRefusal(error)
        ?? projectPermissionErrorMessage(error, 'threads.write', `Could not ${action} this item.`))
    } finally {
      statusActionInFlightRef.current = false
      setActionPending(false)
    }
  }

  return (
    <CommentPopover
      pinX={pinX}
      pinY={pinY}
      zoom={zoom}
      width={432}
      anchorHalfWidth={anchorHalfWidth}
      anchorHalfHeight={anchorHalfHeight}
      resizable
      onClose={onClose}
      closeDisabled={closeDisabled}
    >
      <div onClick={() => setOpenMenu(null)} onKeyDown={handleMenuKeyDown}>
        {/* Meta bar: author / priority */}
        <div className="flex flex-wrap items-center gap-1.5 px-3 py-2">
          <Send aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          {authorName && (
            <span className="flex shrink-0 items-center gap-1.5 rounded-full border border-primary/20 bg-accent py-0.5 pl-0.5 pr-2 text-xs font-medium text-foreground">
              <span
                className="flex h-[18px] w-[18px] items-center justify-center rounded-full text-[9px] font-semibold text-white"
                style={{ backgroundColor: avatarColorFor(authorName) }}
              >
                {initialsFor(authorName)}
              </span>
              {authorName.split(' ')[0]}
            </span>
          )}

          <span className="relative ml-auto flex shrink-0 items-center gap-1">
            <DisabledReasonTooltip reason={priorityDisabledReason}>
              <button
                type="button"
                aria-label={item._issuePin ? 'Severity' : 'Priority'}
                aria-expanded={openMenu === 'priority'}
                disabled={!projectId || updatePriority.isPending || !!priorityDisabledReason}
                title={priorityDisabledReason ? undefined : 'Priority'}
                onClick={toggleMenu('priority')}
                className="flex items-center gap-1.5 rounded-full border border-border bg-background px-2.5 py-1 text-xs font-semibold text-foreground hover:bg-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
              >
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: issueSeverity?.color ?? priorityColor[item.priority] }}
                />
                {issueSeverity?.label ?? priorityLabel[item.priority]}
                {!item._issuePin && <ChevronDown className="h-3 w-3 text-muted-foreground" />}
              </button>
            </DisabledReasonTooltip>
            {openMenu === 'priority' && !priorityDisabledReason && (
              <DfmPriorityMenu
                priority={item.priority}
                onSelect={handlePriorityChange}
              />
            )}
            <DisabledReasonTooltip reason={deleteControlDisabledReason}>
              <button
                type="button"
                disabled={readOnly || failedPending || !canDelete}
                onClick={async () => {
                  if (readOnly || failedPending || !canDelete) return
                  const ok = await confirm({
                    variant: 'destructive',
                    title: 'Delete this comment and all replies?',
                    description: 'This cannot be undone.',
                    confirmLabel: 'Delete',
                  })
                  if (ok) handleDeleteDfmItem(item.id)
                }}
                aria-label="Delete comment"
                className="rounded p-0.5 text-muted-foreground transition-colors hover:bg-kyumi-critical-bg hover:text-kyumi-critical-text disabled:cursor-not-allowed disabled:opacity-60"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </DisabledReasonTooltip>
            <button
              type="button"
              onClick={onClose}
              disabled={closeDisabled}
              aria-label="Close"
              className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </span>
        </div>
        {priorityErrorMessage && (
          <p role="alert" className="px-4 pb-2 text-[11px] text-kyumi-critical-text">
            {priorityErrorMessage}
          </p>
        )}
        <div className="h-px bg-muted" />

        {/* Root comment: role badge + timestamp, title, description */}
        <div className="px-4 pb-3 pt-2.5">
          <div className="mb-1.5 flex items-center gap-2">
            <span className="rounded border border-border bg-muted px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              {rootMessage?.authorRoleLabel ?? 'Owner'}
            </span>
            <span className="text-[11px] text-muted-foreground">
              {compactRelativeTime(rootMessage?.timestamp ?? item.createdAt ?? new Date().toISOString())}
            </span>
            <span className="ml-auto max-w-[90px] truncate text-[10px] text-muted-foreground">{item.location}</span>
          </div>
          <EditableTitle
            value={item.title}
            canEdit={canEditTitle && !readOnly}
            onCommit={handleRenameTitle}
            ariaLabel="Comment title"
            displayClassName={cn(
              'text-[15px] font-semibold leading-snug text-foreground',
              canEditTitle && !readOnly && 'cursor-text rounded px-0.5 hover:bg-muted',
            )}
            inputClassName="w-full min-w-0 rounded border border-primary bg-background px-1 py-0.5 text-[15px] font-semibold text-foreground outline-none"
          />
          {rootMessage?.body && (
            <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">{rootMessage.body}</p>
          )}
        </div>

        {/* Attachments */}
        {(item.attachments?.length ?? 0) > 0 && (
          <div className="flex flex-wrap gap-1.5 px-4 pb-2.5">
            {item.attachments!.map((attachment) => (
              <button
                key={attachment.id}
                type="button"
                onClick={() => { void openAttachment(attachment) }}
                className="flex items-center gap-1 rounded-full border border-border bg-muted px-2 py-0.5 text-[11px] font-medium text-[var(--k-text-secondary)] hover:border-primary/30 hover:text-primary"
              >
                <Paperclip className="h-2.5 w-2.5 shrink-0 text-muted-foreground" />
                <span className="max-w-36 truncate">{attachment.fileName}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Replies - scrollable */}
      <div className="h-px shrink-0 bg-muted" />
      <ThreadMessages>
        {item.comments.length === 0 ? (
          <p className="py-3 text-center text-xs text-muted-foreground">No comments yet</p>
        ) : (
          item.comments.map((msg) => (
            <ThreadMessageRow key={msg.id} message={msg} />
          ))
        )}
      </ThreadMessages>

      {failedPending ? (
        <div className="m-3 flex shrink-0 items-center gap-3 rounded-lg border border-kyumi-critical bg-kyumi-critical-bg px-3 py-2.5" role="alert">
          <p className="min-w-0 flex-1 text-[11px] text-kyumi-critical-text">{pendingFailureReason}</p>
          {item._tempId && onDismissPendingPin && (
            <button
              type="button"
              onClick={() => onDismissPendingPin(item._tempId!)}
              className="shrink-0 rounded-md border border-kyumi-critical bg-background px-2.5 py-1 text-[11px] font-semibold text-kyumi-critical-text hover:bg-kyumi-critical-bg"
            >
              Dismiss
            </button>
          )}
        </div>
      ) : (
        <>
          {readOnly && (
            <p className="mx-3.5 mt-2 shrink-0 rounded-lg bg-kyumi-warning-bg px-3 py-2 text-[11px] text-kyumi-warning-text">
              {readOnlyMessage}
            </p>
          )}

          {/* Reply composer remains visible in read-only mode so the denial is discoverable. */}
          <div className="shrink-0">
            <ThreadComposer
              onSend={handleSendReply}
              isPending={anyPending}
              disabled={readOnly}
              disabledReason={readOnly ? readOnlyMessage : undefined}
              ownerUserId={user?.id ?? ''}
              projectId={projectId ?? ''}
              threadId={item.id}
            />
          </div>

          {/* The GD&T button swaps the footer for the injected symbol picker
              (Comment Box mockups); cancelling returns the normal footer. */}
          {gdtPickerOpen && renderGdtPicker ? (
            renderGdtPicker(() => setGdtPickerOpen(false))
          ) : (
            <DfmThreadFooter
              shape={item.shape}
              readOnly={readOnly}
              readOnlyMessage={readOnlyMessage}
              isResolved={isResolved}
              anyPending={anyPending}
              attachmentPending={addThreadAttachments.isPending}
              canReposition={canReposition}
              repositionDisabledReason={repositionDisabledReason}
              onAttachFiles={handleAttachFiles}
              onReposition={onReposition}
              onAction={(action) => { void handleAction(action) }}
              onGdtClick={renderGdtPicker ? () => setGdtPickerOpen(true) : undefined}
            />
          )}
        </>
      )}
    </CommentPopover>
  )
}
