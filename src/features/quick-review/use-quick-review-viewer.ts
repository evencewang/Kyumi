import { useCallback, useEffect, useRef, useState, type MouseEvent, type RefObject } from 'react'
import { useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useConfirm } from '@/hooks/use-confirm'
import { useUnsavedChangesGuard } from '@/hooks/use-unsaved-changes-guard'
import type { QuickReviewRuntime } from './quick-review-runtime-client'
import type { QuickReviewPorts } from './use-quick-review-tool'
import { quickReviewVersion, type QuickReviewAnchor, type QuickReviewCommentDraft, type QuickReviewIdentity, type QuickReviewItem } from './types'

const emptyDraft = (): QuickReviewCommentDraft => ({ title: '', description: '', priority: 'medium', severity: null, attachments: [] })

/** An unassigned file raises no Issue (R170, R197); the server refuses with the same line. */
export const QUICK_REVIEW_UNASSIGNED_LINE = 'Assign this file to a node to raise issues on it.'

export function useQuickReviewViewer({ item, identity, runtime, getArtifacts, beforeClose, onSaved }: {
  item: QuickReviewItem
  identity: QuickReviewIdentity
  runtime: QuickReviewRuntime
  getArtifacts: QuickReviewPorts['getArtifacts']
  beforeClose: RefObject<() => Promise<boolean>>
  onSaved: () => Promise<unknown>
}) {
  const confirm = useConfirm()
  const [armed, setArmed] = useState(false)
  const [anchor, setAnchor] = useState<QuickReviewAnchor | null>(null)
  const [draft, setDraft] = useState(emptyDraft)
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<Error | null>(null)
  const [pdfPages, setPdfPages] = useState(1)
  const drawingRef = useRef<HTMLDivElement | null>(null)
  const operation = useRef<{ input: string; id: string } | null>(null)
  const savingRef = useRef(false)
  const version = quickReviewVersion(item)
  // A raise lands on the node the file is assigned to, so only an assigned item takes one.
  const canRaise = item.capabilities.can_comment && !!item.assignment
  const key = ['quick-reviews', identity.organizationId, identity.userId, 'item', item.id]
  const collaboration = useQuery({ queryKey: [...key, 'collaboration'], enabled: !!version,
    queryFn: ({ signal }) => runtime.collaboration(item.id, signal), retry: false, refetchInterval: 10_000 })
  const artifacts = useQuery({ queryKey: [...key, 'artifacts', version?.id], enabled: !!version && item.readiness === 'ready',
    queryFn: ({ signal }) => getArtifacts(version!.id, signal, runtime.transport), retry: false, refetchInterval: 60_000 })
  const dirty = !!draft.title || !!draft.description || draft.priority !== 'medium' || draft.severity !== null
  useUnsavedChangesGuard(dirty || saving)
  const cancelDraft = useCallback(async () => {
    if (savingRef.current) return false
    if (dirty && !await confirm({ title: 'Discard comment?', description: 'Your unsaved comment will be lost.', confirmLabel: 'Discard', variant: 'destructive' })) return false
    setAnchor(null); setDraft(emptyDraft()); setArmed(false); setError(null)
    return true
  }, [confirm, dirty])
  useEffect(() => {
    beforeClose.current = cancelDraft
    return () => { beforeClose.current = async () => true }
  }, [beforeClose, cancelDraft])

  function place(next: QuickReviewAnchor) {
    if (!canRaise || savingRef.current || anchor) return
    setAnchor(next); setArmed(false); setSelectedThreadId(null); setError(null)
  }
  function place2d(event: MouseEvent<HTMLDivElement>) {
    if (!armed || !drawingRef.current) return
    const rect = drawingRef.current.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    place({ shape: 'pin', x: (event.clientX - rect.left) / rect.width * 100, y: (event.clientY - rect.top) / rect.height * 100 })
  }
  async function save() {
    if (!version || !anchor || !draft.title.trim() || !canRaise || savingRef.current) return
    if (!draft.severity) { setError(new Error('Pick a severity.')); return }
    // Quick Review raises a Finding on the node's current revision (21-issues-tasks
    // B-series): no tags, and the Issue is the node's, so its read will not list it;
    // one toast says where it went.
    const command = { file_version_id: version.id, title: draft.title.trim(), body: draft.description.trim(),
      thread_type: 'finding' as const, message_type: 'comment' as const, workflow_status: 'open' as const,
      annotation_page_number: 1, annotation_shape: anchor.shape, annotation_x: anchor.x, annotation_y: anchor.y,
      annotation_geometry: anchor.geometry ?? {}, priority: draft.priority, severity: draft.severity,
    }
    const input = JSON.stringify(command)
    if (operation.current?.input !== input) operation.current = { input, id: crypto.randomUUID() }
    savingRef.current = true; setSaving(true); setError(null)
    try {
      const raised = await runtime.createThread(item.id, command, operation.current.id)
      setAnchor(null); setDraft(emptyDraft()); operation.current = null
      const node = item.assignment?.part_name
      const revision = raised.part_id && raised.release_node_id
        ? await runtime.revisionNumberOf(raised.part_id, raised.release_node_id).catch(() => null)
        : null
      if (node) toast.success(revision === null ? `Raised on ${node}` : `Raised on ${node} Rev ${revision}`)
      await collaboration.refetch(); await onSaved()
    } catch (caught) { setError(caught instanceof Error ? caught : new Error('Could not save the comment.')) }
    finally { savingRef.current = false; setSaving(false) }
  }
  async function reply(threadId: string, body: string, operationId: string) {
    await runtime.reply(threadId, body, operationId)
    await collaboration.refetch(); await onSaved()
  }
  return { item, version, canRaise, collaboration, artifacts, armed, setArmed, anchor, place, place2d, draft, setDraft,
    saving, error, cancelDraft, save, reply, selectedThreadId, setSelectedThreadId, drawingRef, pdfPages, setPdfPages }
}
