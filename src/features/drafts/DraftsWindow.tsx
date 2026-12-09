import { useRef, useState, type KeyboardEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'

import { CursorTooltip } from '@/components/ui/cursor-tooltip'
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { KyumiButton } from '@/components/ui/kyumi-actions'
import { KyumiMntDialogContent, KyumiMntMenuContent } from '@/components/ui/kyumi-mnt-overlays'
import {
  KyumiDialogDescription,
  KyumiDialogTitle,
  KyumiMenu,
  KyumiMenuItem,
  KyumiMenuTrigger,
} from '@/components/ui/kyumi-overlays'
import { KyumiIcon } from '@/design-system'
import { useOptionalOrganization } from '@/features/org-context'

import {
  deleteDraftRuntime,
  newDraftCommandIdentity,
  renameDraftRuntime,
  type DraftCommandIdentity,
  type DraftSummary,
} from './drafts-runtime-client'
import { draftAnswerLost, draftRefusalLine } from './lib/draft-refusals'
import { draftPair, draftTileLine, draftTitle, orderDraftTiles } from './lib/draft-words'
import { partWindowsKey } from './use-part-revisions'

import './drafts.css'

const RENAME_FAILED = 'Couldn’t rename the draft. Try again.'
const DELETE_FAILED = 'Couldn’t delete the draft. Try again.'

export interface DraftsWindowProps {
  projectId: string
  partId: string
  nodeName: string
  partNumber: string | null
  /** The node's current revision, the head's "REV 2". */
  revisionNumber: number | null
  drafts: readonly DraftSummary[]
  viewerId: string | null
  onOpenDraft: (draftId: string) => void
  onNewDraft: () => void
  /** A draft this window deleted: the host lets it go without a word. */
  onDeleted?: (draftId: string) => void
  onClose: () => void
}

/**
 * The drafts window (R105, R93, R153; final-surfaces-words §2.5): the node's
 * name and number, "REV 2" and "Drafts"; "Existing drafts" as tiles three
 * across, the viewer's own first, then newest; a New draft tile; Cancel.
 * A tile opens its draft. Its ⋯ offers Rename and Delete to the starter and
 * the org owner: Rename turns the title into a field (Enter names it, Escape
 * leaves it, closing the window keeps it), dead with "Withdraw first" while
 * the draft is in review; Delete asks first and withdraws a pending ask with
 * it (R155): the confirm holds while it runs, closes when it lands, and on a
 * refusal keeps its one line while Delete draft retries (R83). Closing with a
 * name typed waits for that rename, and stays with its line if it is refused.
 * The host closes the window when its node has no draft left.
 */
export function DraftsWindow({
  projectId,
  partId,
  nodeName,
  partNumber,
  revisionNumber,
  drafts,
  viewerId,
  onOpenDraft,
  onNewDraft,
  onDeleted,
  onClose,
}: DraftsWindowProps) {
  const queryClient = useQueryClient()
  // The org owner renames and deletes any draft, as its starter does (R153).
  const isOrgOwner = useOptionalOrganization()?.activeOrganization?.roleKey === 'org.owner'
  const [renaming, setRenaming] = useState<{ draftId: string; value: string } | null>(null)
  const [deleting, setDeleting] = useState<DraftSummary | null>(null)
  const [deleteFailure, setDeleteFailure] = useState<string | null>(null)
  const [pendingIds, setPendingIds] = useState<ReadonlySet<string>>(() => new Set())
  const [failure, setFailure] = useState<string | null>(null)
  // Closing with a name typed: the window waits for that rename.
  const [closing, setClosing] = useState(false)
  // A command whose answer was lost is sent again with the same identity.
  const identities = useRef(new Map<string, { key: string; identity: DraftCommandIdentity }>())
  const tiles = orderDraftTiles(drafts, viewerId)

  const identityFor = (key: string) => {
    const kept = identities.current.get(key)
    if (kept) return kept.identity
    const identity = newDraftCommandIdentity()
    identities.current.set(key, { key, identity })
    return identity
  }
  const settle = (key: string, error: unknown) => {
    if (!draftAnswerLost(error)) identities.current.delete(key)
  }
  const mark = (draftId: string, pending: boolean) => {
    setPendingIds((current) => {
      const next = new Set(current)
      if (pending) next.add(draftId)
      else next.delete(draftId)
      return next
    })
  }
  const refresh = () => queryClient.invalidateQueries({ queryKey: partWindowsKey(projectId, partId) })

  /** Names a draft; true when it landed or nothing changed. */
  const rename = async (draft: DraftSummary, value: string) => {
    setFailure(null)
    const name = value.trim() || null
    if (name === (draft.name?.trim() || null)) return true
    const key = `rename:${draft.id}:${name ?? ''}`
    mark(draft.id, true)
    try {
      await renameDraftRuntime({ draftId: draft.id, name, identity: identityFor(key) })
      identities.current.delete(key)
      await refresh()
      return true
    } catch (error) {
      settle(key, error)
      setFailure(draftRefusalLine(error, RENAME_FAILED))
      return false
    } finally {
      mark(draft.id, false)
    }
  }

  const remove = async (draft: DraftSummary) => {
    const key = `delete:${draft.id}`
    setDeleteFailure(null)
    mark(draft.id, true)
    try {
      await deleteDraftRuntime({ draftId: draft.id, identity: identityFor(key) })
      identities.current.delete(key)
      onDeleted?.(draft.id)
      setDeleting(null)
      await refresh()
    } catch (error) {
      settle(key, error)
      setDeleteFailure(draftRefusalLine(error, DELETE_FAILED))
    } finally {
      mark(draft.id, false)
    }
  }

  // Closing keeps a name being typed, as Enter would, and waits for it: a
  // refusal keeps the window, the field and the name, with its line.
  const close = async () => {
    if (closing) return
    const draft = renaming ? drafts.find((candidate) => candidate.id === renaming.draftId) : undefined
    if (!renaming || !draft) {
      onClose()
      return
    }
    setClosing(true)
    const landed = await rename(draft, renaming.value)
    setClosing(false)
    if (landed) onClose()
  }

  const commitRename = () => {
    if (!renaming || closing) return
    const draft = drafts.find((candidate) => candidate.id === renaming.draftId)
    setRenaming(null)
    if (draft) void rename(draft, renaming.value)
  }

  const handleFieldKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      commitRename()
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open, details) => {
        if (open) return
        // Escape in the name field leaves the name as it was; the window stays.
        if (renaming && details?.reason === 'escape-key') {
          if (!closing) setRenaming(null)
          return
        }
        void close()
      }}
    >
      <KyumiMntDialogContent className="k-mnt-uprev-dialog k-drafts-window" showCloseButton={false}>
        <header className="k-mnt-uprev-dialog__header">
          <KyumiIcon aria-hidden="true" className="k-drafts-window__glyph" name="up-rev" />
          <div className="k-mnt-uprev-dialog__identity">
            <KyumiDialogTitle>{nodeName}</KyumiDialogTitle>
            {partNumber ? (
              <KyumiDialogDescription className="k-mnt-uprev-dialog__part-number">{partNumber}</KyumiDialogDescription>
            ) : null}
          </div>
          <span className="k-drafts-window__standing">
            {revisionNumber !== null ? <strong>REV {revisionNumber}</strong> : null}
            <span>Drafts</span>
          </span>
        </header>

        <div className="k-mnt-uprev-dialog__body k-drafts-window__body">
          <span className="k-mnt-uprev-dialog__label" id={`drafts-${partId}`}>Existing drafts</span>
          <ul aria-labelledby={`drafts-${partId}`} className="k-drafts-window__tiles">
            {tiles.map((draft) => {
              const title = draftTitle(draft)
              const line = draftTileLine(draft, viewerId)
              const inReview = draft.state === 'in_review'
              const canManage = isOrgOwner || (viewerId !== null && draft.startedBy === viewerId)
              const pending = pendingIds.has(draft.id)
              const renamingThis = renaming?.draftId === draft.id
              return (
                <li className="k-drafts-window__tile" data-pending={pending || undefined} key={draft.id}>
                  <KyumiIcon aria-hidden="true" className="k-drafts-window__tile-glyph" name="drawing" />
                  {renamingThis ? (
                    <span className="k-drafts-window__text">
                      <input
                        aria-label="Name this draft"
                        autoFocus
                        className="k-mnt-uprev-dialog__input k-drafts-window__field"
                        maxLength={200}
                        onChange={(event) => setRenaming({ draftId: draft.id, value: event.target.value })}
                        onKeyDown={handleFieldKey}
                        placeholder="Name this draft"
                        value={renaming.value}
                      />
                      <span className="k-drafts-window__hint">Enter names it · Esc leaves it</span>
                    </span>
                  ) : (
                    <button
                      className="k-drafts-window__open"
                      onClick={() => onOpenDraft(draft.id)}
                      type="button"
                    >
                      <span className="k-drafts-window__title">{title}</span>
                      <span className="k-drafts-window__line">{line}</span>
                    </button>
                  )}
                  {canManage && !renamingThis ? (
                    <KyumiMenu>
                      <KyumiMenuTrigger
                        aria-label={`Actions for ${line}`}
                        className="k-drafts-window__more"
                        disabled={pending}
                        type="button"
                      >
                        <KyumiIcon name="more" />
                      </KyumiMenuTrigger>
                      <KyumiMntMenuContent align="end">
                        {inReview ? (
                          <CursorTooltip content="Withdraw first">
                            <KyumiMenuItem disabled nativeButton render={<button type="button" />}>
                              Rename
                            </KyumiMenuItem>
                          </CursorTooltip>
                        ) : (
                          <KyumiMenuItem
                            nativeButton
                            onClick={() => {
                              setFailure(null)
                              setRenaming({ draftId: draft.id, value: draft.name ?? '' })
                            }}
                            render={<button type="button" />}
                          >
                            Rename
                          </KyumiMenuItem>
                        )}
                        <KyumiMenuItem
                          nativeButton
                          onClick={() => {
                            setFailure(null)
                            setDeleting(draft)
                          }}
                          render={<button type="button" />}
                        >
                          Delete
                        </KyumiMenuItem>
                      </KyumiMntMenuContent>
                    </KyumiMenu>
                  ) : null}
                </li>
              )
            })}
            <li className="k-drafts-window__tile k-drafts-window__tile--new">
              {/* Opens the New draft window in place of this one (03b). */}
              <button className="k-drafts-window__new" onClick={onNewDraft} type="button">
                <KyumiIcon aria-hidden="true" name="plus" />
                <span>New draft</span>
              </button>
            </li>
          </ul>
          {failure ? <p className="k-drafts-window__error" role="alert">{failure}</p> : null}
        </div>

        <footer className="k-mnt-uprev-dialog__footer">
          <KyumiButton disabled={closing} onClick={() => void close()} variant="ghost">Cancel</KyumiButton>
        </footer>

        {deleting ? (
          <DeleteDraftConfirm
            busy={pendingIds.has(deleting.id)}
            draft={deleting}
            error={deleteFailure}
            onCancel={() => {
              setDeleting(null)
              setDeleteFailure(null)
            }}
            onConfirm={() => void remove(deleting)}
          />
        ) : null}
      </KyumiMntDialogContent>
    </Dialog>
  )
}

/**
 * The delete confirm on the compact dialog recipe, as the Remove confirm is:
 * the pair in the title, since a name can repeat or be absent, the files line
 * when the draft holds any, then Cancel · Delete draft. It holds, both buttons
 * dead, while the delete runs; a refusal reads its one line and the same
 * button retries (R83, the shared confirm's promise form).
 */
function DeleteDraftConfirm({
  busy,
  draft,
  error,
  onCancel,
  onConfirm,
}: {
  busy: boolean
  draft: DraftSummary
  error: string | null
  onCancel: () => void
  onConfirm: () => void
}) {
  const cancelRef = useRef<HTMLButtonElement>(null)
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onCancel() }}>
      <KyumiMntDialogContent
        className="k-mnt-compact-dialog k-mnt-remove-dialog"
        initialFocus={cancelRef}
        showCloseButton={false}
        tone="destructive"
      >
        <DialogHeader className="k-mnt-compact-dialog__header">
          <DialogTitle className="k-mnt-compact-dialog__title">
            {draft.state === 'in_review'
              ? `Withdraw the up-rev and delete Draft ${draftPair(draft)}?`
              : `Delete Draft ${draftPair(draft)}?`}
          </DialogTitle>
          {draft.fileCount > 0 ? (
            <DialogDescription className="k-mnt-remove-dialog__copy">
              Its {draft.fileCount} {draft.fileCount === 1 ? 'file goes' : 'files go'} with it.
            </DialogDescription>
          ) : null}
        </DialogHeader>
        {error ? <p className="k-mnt-compact-dialog__error" role="alert">{error}</p> : null}
        <footer className="k-mnt-compact-dialog__footer">
          <KyumiButton disabled={busy} onClick={onCancel} ref={cancelRef} variant="ghost">Cancel</KyumiButton>
          <KyumiButton disabled={busy} onClick={onConfirm} variant="danger">
            {busy ? 'Deleting…' : 'Delete draft'}
          </KyumiButton>
        </footer>
      </KyumiMntDialogContent>
    </Dialog>
  )
}
