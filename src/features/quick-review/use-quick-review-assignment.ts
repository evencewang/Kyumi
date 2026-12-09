import { useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { CommandTransport } from '@/features/_shared'
import { useUnsavedChangesGuard } from '@/hooks/use-unsaved-changes-guard'
import type { QuickReviewRuntime } from './quick-review-runtime-client'
import type { QuickReviewAssignCommand, QuickReviewAssignmentResult, QuickReviewIdentity, QuickReviewItem, QuickReviewProjectPage } from './types'

export interface QuickReviewAssignmentPorts {
  loadProjects: (input: { q?: string; status: 'active'; limit: number; cursor?: string }, signal: AbortSignal | undefined, transport: CommandTransport) => Promise<QuickReviewProjectPage>
  viewerHref: (result: Pick<QuickReviewAssignmentResult, 'project_id' | 'part_id' | 'part_release_id' | 'part_checkin_id' | 'file_id' | 'file_version_id'>) => string
  catalogueHref: (projectId: string) => string
}
export interface QuickReviewAssignmentInput extends QuickReviewAssignmentPorts {
  item: QuickReviewItem
  identity: QuickReviewIdentity
  runtime: QuickReviewRuntime
  onAssigned: (result: QuickReviewAssignmentResult) => void
  onClose: () => void
}

export function useQuickReviewAssignment({ item, identity, runtime, loadProjects, onAssigned }: QuickReviewAssignmentInput) {
  const client = useQueryClient()
  const [step, setStep] = useState(0)
  const [search, setSearch] = useState('')
  const [cursor, setCursor] = useState<string>()
  const [destination, setDestination] = useState<{ id: string; name: string } | 'new' | null>(null)
  const [projectName, setProjectName] = useState('')
  const [partName, setPartName] = useState(item.file?.name.replace(/\.[^.]+$/, '') ?? '')
  const [partNumber, setPartNumber] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [stale, setStale] = useState(false)
  const [result, setResult] = useState<QuickReviewAssignmentResult | null>(null)
  const attempt = useRef<{ fingerprint: string; operationId: string } | null>(null)
  const committing = useRef(false)
  const prefix = ['quick-review-assignment', identity.organizationId, identity.userId, item.id]
  const projects = useQuery({ queryKey: [...prefix, 'projects', search, cursor], retry: false,
    queryFn: ({ signal }) => loadProjects({ q: search || undefined, status: 'active', limit: 50, cursor }, signal, runtime.transport) })
  const creation = useQuery({ queryKey: [...prefix, 'preview', 'new'], retry: false,
    queryFn: ({ signal }) => runtime.assignmentPreview(item.id, undefined, signal) })
  const projectId = destination && destination !== 'new' ? destination.id : undefined
  const existing = useQuery({ queryKey: [...prefix, 'preview', projectId], enabled: !!projectId, retry: false,
    queryFn: ({ signal }) => runtime.assignmentPreview(item.id, projectId, signal) })
  const preview = destination === 'new' ? creation : existing
  useUnsavedChangesGuard(pending)
  const canCommit = !!destination && !!partName.trim() && !!preview.data?.can_assign && !preview.isError && !stale && !pending
    && (destination !== 'new' || (!!projectName.trim() && !!creation.data?.can_create_project))

  async function commit() {
    if (!canCommit || committing.current || !preview.data) return
    const command: QuickReviewAssignCommand = { part_name: partName.trim(),
      ...(partNumber.trim() ? { part_number: partNumber.trim() } : {}),
      expected_destination_state: preview.data.destination_state,
      ...(destination === 'new' ? { new_project: { name: projectName.trim() } }
        : { project_id: projectId, structure_version: preview.data.structure_version! }) }
    const fingerprint = JSON.stringify(command)
    if (attempt.current?.fingerprint !== fingerprint) attempt.current = { fingerprint, operationId: crypto.randomUUID() }
    committing.current = true
    setPending(true)
    setError(null)
    try {
      const assigned = await runtime.assign(item.id, command, attempt.current.operationId)
      setResult(assigned)
      onAssigned(assigned)
      void client.invalidateQueries({ queryKey: ['project-catalog'] })
      void client.invalidateQueries({ queryKey: ['part-catalog'] })
      void client.invalidateQueries({ queryKey: ['projects'] })
    } catch (caught) {
      if (caught instanceof Error && 'code' in caught && caught.code === 'STRUCTURE_VERSION_CONFLICT') {
        setStale(true)
        setError('This project changed. Refresh the destination and review the outcome before assigning.')
      } else setError(caught instanceof Error ? caught.message : 'Assignment failed. Your private review is unchanged.')
    } finally { committing.current = false; setPending(false) }
  }
  async function refreshPreview() {
    const next = await preview.refetch()
    if (next.isSuccess) { setStale(false); setError(null); attempt.current = null }
  }
  function choose(next: typeof destination) { setDestination(next); setError(null); setStale(false) }
  return { step, setStep, search, setSearch: (value: string) => { setSearch(value); setCursor(undefined) }, cursor, setCursor,
    destination, choose, projectName, setProjectName, partName, setPartName, partNumber, setPartNumber,
    projects, creation, preview, pending, error, stale, result, canCommit, commit, refreshPreview }
}
