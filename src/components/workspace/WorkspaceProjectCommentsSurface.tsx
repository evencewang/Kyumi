import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, MessageSquareText } from 'lucide-react'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react'

import { KyumiButton } from '@/components/ui/kyumi-actions'
import { useProjectCommentTargets } from '@/features/dfm'
import { viewerProjectAccessRefusal, type MasterNodeTreeSnapshotCollaborationPort } from '@/features/master-node-tree'
import { useConfirm } from '@/hooks/use-confirm'
import type { DfmItem } from '@/types'

interface WorkspaceProjectCommentsSurfaceProps {
  collaboration: MasterNodeTreeSnapshotCollaborationPort
  focusId?: string
  onClose: () => void
  onFocusVisible?: (focusId: string) => void
  projectId: string
  projectName: string
  registerBeforeLeave?: (guard: () => Promise<boolean>) => (() => void)
  commentAccess?: {
    allowed: boolean
    reason: string | null
  }
  writeAccess: {
    allowed: boolean
    reason: string | null
  }
}

function isUnscopedProjectThread(item: DfmItem) {
  return item.file_version_id == null
    && item.part_id == null
    && item.checkin_id == null
}

export function WorkspaceProjectCommentsSurface({
  collaboration,
  commentAccess,
  focusId,
  onClose,
  onFocusVisible,
  projectId,
  projectName,
  registerBeforeLeave,
  writeAccess,
}: WorkspaceProjectCommentsSurfaceProps) {
  const confirm = useConfirm()
  const targets = useProjectCommentTargets(projectId)
  const projectThreads = useMemo(
    () => targets.items.filter(isUnscopedProjectThread),
    [targets.items],
  )
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null)
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({})
  const [pendingAction, setPendingAction] = useState<
    'reply' | 'status' | 'archive' | null
  >(null)
  const [mutationError, setMutationError] = useState<string | null>(null)
  // One identity per intent across its retries, so a retry is the same
  // command and the server replays its receipt (contract §4.5).
  const statusOperations = useRef(new Map<string, string>())
  const statusOperationId = (issueId: string, status: 'open' | 'resolved') => {
    const key = `${issueId}:${status}`
    const held = statusOperations.current.get(key)
    if (held) return held
    const minted = crypto.randomUUID()
    statusOperations.current.set(key, minted)
    return minted
  }
  const replyDraftsRef = useRef(replyDrafts)
  const visibleFocusRef = useRef<string | null>(null)
  replyDraftsRef.current = replyDrafts

  useEffect(() => {
    if (focusId === undefined) return
    if (!projectThreads.some((thread) => thread.id === focusId)) {
      setSelectedThreadId(null)
      return
    }
    setSelectedThreadId(focusId)
    if (visibleFocusRef.current === focusId) return
    visibleFocusRef.current = focusId
    onFocusVisible?.(focusId)
  }, [focusId, onFocusVisible, projectThreads])

  useEffect(() => {
    if (!selectedThreadId) return
    if (!projectThreads.some((thread) => thread.id === selectedThreadId)) {
      setSelectedThreadId(null)
    }
  }, [projectThreads, selectedThreadId])

  const selectedThread = projectThreads.find(
    (thread) => thread.id === selectedThreadId,
  ) ?? null
  const messages = useQuery({
    queryKey: ['issue-messages', selectedThreadId, 'project-comments'],
    enabled: Boolean(selectedThreadId),
    queryFn: ({ signal }) => collaboration.issues.readMessages(selectedThreadId!, signal),
  })

  const guardBeforeLeave = useCallback(async () => {
    const hasReplyDraft = Object.values(replyDraftsRef.current).some(
      (draft) => draft.trim().length > 0,
    )
    if (!hasReplyDraft) return true
    const confirmed = await confirm({
      variant: 'destructive',
      title: 'Discard this comment draft?',
      description: 'Your unfinished comment will be discarded.',
      confirmLabel: 'Discard draft',
    })
    if (confirmed) setReplyDrafts({})
    return confirmed
  }, [confirm])

  useEffect(() => {
    if (!registerBeforeLeave) return
    return registerBeforeLeave(guardBeforeLeave)
  }, [guardBeforeLeave, registerBeforeLeave])

  const close = useCallback(() => {
    void guardBeforeLeave().then((allowed) => {
      if (allowed) onClose()
    })
  }, [guardBeforeLeave, onClose])

  const canWrite = writeAccess.allowed && collaboration.issues.canCreate
  const canComment = (commentAccess?.allowed ?? writeAccess.allowed)
    && (collaboration.issues.canComment ?? collaboration.issues.canCreate)
  const commentDisabledReason = canComment ? null
    : commentAccess?.reason ?? collaboration.issues.commentDisabledReason
      ?? writeAccess.reason ?? collaboration.issues.disabledReason ?? 'Comments are unavailable.'
  const writeDisabledReason = canWrite
    ? null
    : writeAccess.reason
      ?? collaboration.issues.disabledReason
      ?? 'Issue updates are unavailable.'
  const mutationDisabled = !canWrite || pendingAction !== null
  const commentDisabled = !canComment || pendingAction !== null
  const replyDraft = selectedThreadId ? replyDrafts[selectedThreadId] ?? '' : ''

  const sendReply = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!selectedThread || !canComment || !replyDraft.trim() || pendingAction) return
    setPendingAction('reply')
    setMutationError(null)
    try {
      await collaboration.issues.reply({
        projectId,
        issueId: selectedThread.id,
        body: replyDraft.trim(),
      })
      setReplyDrafts((drafts) => ({ ...drafts, [selectedThread.id]: '' }))
      await messages.refetch()
    } catch (error) {
      setMutationError(viewerProjectAccessRefusal(error)
        ? 'Comment access is no longer available. Your draft has been kept.'
        : 'Could not send this comment. Try again.')
    } finally {
      setPendingAction(null)
    }
  }

  // The close and reopen commands are the issue feature's: they carry the
  // version the caller read and the outcome, if any, that was given. Nothing
  // here writes an outcome sentence of its own, so the server is the judge of
  // a close with none (R121, principle 13).
  const setThreadStatus = async () => {
    const change = collaboration.issues.feature?.setStatus
    if (!selectedThread || !canWrite || pendingAction || !change) return
    const status = selectedThread.status === 'resolved' ? 'open' : 'resolved'
    setPendingAction('status')
    setMutationError(null)
    try {
      await change({
        projectId,
        issueId: selectedThread.id,
        status,
        expectedVersion: null,
        operationId: statusOperationId(selectedThread.id, status),
      })
      statusOperations.current.delete(`${selectedThread.id}:${status}`)
      await targets.refetch()
    } catch {
      setMutationError('Could not update this issue. Try again.')
    } finally {
      setPendingAction(null)
    }
  }

  const archiveThread = async () => {
    if (!selectedThread || !canWrite || pendingAction) return
    setPendingAction('archive')
    setMutationError(null)
    try {
      await collaboration.issues.archive({
        projectId,
        issueId: selectedThread.id,
      })
      await targets.refetch()
    } catch {
      setMutationError('Could not archive this issue. Try again.')
    } finally {
      setPendingAction(null)
    }
  }

  return (
    <section
      aria-label={`${projectName} project comments`}
      className="k-mnt-v1-9 flex h-full min-h-0 flex-1 flex-col bg-[var(--k-bg-canvas)] text-[var(--k-text-primary)]"
    >
      <header className="flex min-h-14 items-center gap-3 border-b border-[var(--k-border-default)] bg-[var(--k-bg-surface)] px-4">
        <KyumiButton aria-label="Back to Master Node Tree" onClick={close} variant="ghost">
          <ArrowLeft aria-hidden="true" className="h-4 w-4" />
          Back to Master Node Tree
        </KyumiButton>
        <div className="min-w-0">
          <h1 className="truncate text-sm font-semibold">{projectName} comments</h1>
          <p className="text-xs text-[var(--k-text-tertiary)]">Project-level issues</p>
        </div>
      </header>

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(15rem,20rem)_minmax(0,1fr)]">
        <nav
          aria-label="Project issues"
          className="min-h-0 overflow-y-auto border-r border-[var(--k-border-default)] bg-[var(--k-bg-surface)] p-3"
        >
          {targets.isPending ? (
            <p className="p-3 text-sm text-[var(--k-text-tertiary)]" role="status">
              Loading project issues…
            </p>
          ) : targets.isError ? (
            <div className="p-3 text-sm" role="alert">
              <p>Could not load project issues.</p>
              <KyumiButton className="mt-3" onClick={() => { void targets.refetch() }}>
                Try again
              </KyumiButton>
            </div>
          ) : projectThreads.length === 0 ? (
            <div className="k-mnt-empty">
              <MessageSquareText aria-hidden="true" className="h-5 w-5" />
              <strong className="k-mnt-empty__title">No project issues yet</strong>
              <span>File and Part discussions stay with their exact saved context.</span>
            </div>
          ) : (
            <ol className="m-0 flex list-none flex-col gap-2 p-0">
              {projectThreads.map((thread) => (
                <li key={thread.id}>
                  <button
                    aria-current={selectedThreadId === thread.id ? 'page' : undefined}
                    aria-label={`Open ${thread.title}`}
                    className="w-full rounded-lg border border-[var(--k-border-subtle)] bg-[var(--k-bg-raised)] p-3 text-left hover:bg-[var(--k-state-hover)] focus-visible:outline-2 focus-visible:outline-[var(--k-focus-ring)]"
                    onClick={() => setSelectedThreadId(thread.id)}
                    type="button"
                  >
                    <span className="block truncate text-sm font-semibold">{thread.title}</span>
                    <span className="mt-1 block line-clamp-2 text-xs text-[var(--k-text-secondary)]">
                      {thread.description || 'No opening message.'}
                    </span>
                    <span className="mt-2 block text-[0.6875rem] font-semibold uppercase tracking-wide text-[var(--k-text-tertiary)]">
                      {thread.status.replace('_', ' ')}
                    </span>
                  </button>
                </li>
              ))}
            </ol>
          )}
        </nav>

        <main className="min-h-0 overflow-y-auto p-6">
          {focusId && !targets.isPending && !selectedThread ? (
            <div className="k-mnt-empty" role="alert">
              <strong className="k-mnt-empty__title">Issue unavailable</strong>
              <span>This project issue is unavailable.</span>
            </div>
          ) : !selectedThread ? (
            <div className="k-mnt-empty">
              <MessageSquareText aria-hidden="true" className="h-6 w-6" />
              <strong className="k-mnt-empty__title">Choose a project issue to read it.</strong>
            </div>
          ) : (
            <article aria-labelledby={`project-thread-${selectedThread.id}`} className="mx-auto flex w-full max-w-3xl flex-col gap-5">
              <header className="border-b border-[var(--k-border-subtle)] pb-4">
                <p className="text-xs font-semibold uppercase tracking-wide text-[var(--k-text-tertiary)]">
                  {selectedThread.status.replace('_', ' ')}
                </p>
                <h2 className="mt-1 text-xl font-semibold" id={`project-thread-${selectedThread.id}`}>
                  {selectedThread.title}
                </h2>
                <p className="mt-2 text-sm text-[var(--k-text-secondary)]">
                  {selectedThread.description || 'No opening message.'}
                </p>
              </header>

              {messages.isPending ? (
                <p className="text-sm text-[var(--k-text-tertiary)]" role="status">Loading comments…</p>
              ) : messages.isError ? (
                <div className="text-sm" role="alert">
                  <p>Could not load comments.</p>
                  <KyumiButton className="mt-2" onClick={() => { void messages.refetch() }}>
                    Try again
                  </KyumiButton>
                </div>
              ) : (
                <ol aria-label="Issue comments" className="m-0 flex list-none flex-col gap-3 p-0">
                  {(messages.data ?? []).map((message) => (
                    <li className="rounded-lg bg-[var(--k-bg-surface)] p-4" key={message.id}>
                      <strong className="text-xs font-semibold">
                        {message.author?.full_name ?? 'Unknown author'}
                      </strong>
                      <p className="mt-1 text-sm text-[var(--k-text-secondary)]">{message.body}</p>
                    </li>
                  ))}
                </ol>
              )}

              {!canComment && commentDisabledReason ? (
                <p className="rounded-lg bg-[var(--k-state-hover)] p-3 text-xs text-[var(--k-text-secondary)]">
                  {commentDisabledReason}
                </p>
              ) : null}
              {mutationError ? <p className="text-sm" role="alert">{mutationError}</p> : null}

              <form className="flex flex-col gap-2" onSubmit={(event) => { void sendReply(event) }}>
                <label className="flex flex-col gap-2 text-xs font-semibold text-[var(--k-text-secondary)]">
                  Comment
                  <textarea
                    aria-label="Comment"
                    className="min-h-24 resize-y rounded-lg border border-[var(--k-border-strong)] bg-[var(--k-bg-surface)] p-3 text-sm font-normal text-[var(--k-text-primary)] disabled:cursor-not-allowed disabled:opacity-60"
                    disabled={commentDisabled}
                    onChange={(event) => {
                      const value = event.target.value
                      setReplyDrafts((drafts) => ({
                        ...drafts,
                        [selectedThread.id]: value,
                      }))
                    }}
                    title={!canComment ? commentDisabledReason ?? undefined : undefined}
                    value={replyDraft}
                  />
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <KyumiButton
                    disabled={commentDisabled || !replyDraft.trim()}
                    type="submit"
                    variant="primary"
                  >
                    Send comment
                  </KyumiButton>
                  <KyumiButton
                    disabled={mutationDisabled || !collaboration.issues.feature?.setStatus}
                    title={writeDisabledReason ?? undefined}
                    onClick={() => { void setThreadStatus() }}
                  >
                    {selectedThread.status === 'resolved' ? 'Reopen issue' : 'Resolve issue'}
                  </KyumiButton>
                  <KyumiButton
                    disabled={mutationDisabled}
                    onClick={() => { void archiveThread() }}
                    variant="ghost"
                  >
                    Archive issue
                  </KyumiButton>
                </div>
              </form>
            </article>
          )}
        </main>
      </div>
    </section>
  )
}
