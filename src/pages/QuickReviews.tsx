import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { QuickReviewViewer } from '@/components/workspace/QuickReviewViewer'
import { useAuth } from '@/hooks/use-auth'
import { useOrganization } from '@/features/org-context'
import { completeFileUploadAttemptRuntime } from '@/features/project-draft'
import { enqueueDurableProcessing, getDurableProcessingArtifacts } from '@/features/processing'
import { QuickReviewAssignmentDialog, QuickReviewList, useQuickReviewTool, type QuickReviewIdentity, type QuickReviewAssignmentResult } from '@/features/quick-review'
import { fetchProjectCatalogRuntime } from '@/features/projects'
import { serializeWorkspaceLocation } from '@/features/workspace-navigation'

function reviewedFileHref(result: Pick<QuickReviewAssignmentResult, 'project_id' | 'part_id' | 'part_release_id' | 'part_checkin_id' | 'file_id' | 'file_version_id'>) {
  return `/project/${encodeURIComponent(result.project_id)}?${serializeWorkspaceLocation({ kind: 'file', partId: result.part_id,
    nodeId: result.part_release_id, checkinId: result.part_checkin_id, fileId: result.file_id, fileVersionId: result.file_version_id })}`
}
const catalogueHref = (projectId: string) => `/projects?tab=parts&project=${encodeURIComponent(projectId)}`

function PrivateQuickReviews({ identity }: { identity: QuickReviewIdentity }) {
  const navigate = useNavigate()
  const { itemId } = useParams()
  const [search] = useSearchParams()
  const tool = useQuickReviewTool({ identity, completeUpload: completeFileUploadAttemptRuntime,
    enqueue: enqueueDurableProcessing, getArtifacts: getDurableProcessingArtifacts, initialItemId: itemId ?? search.get('item') ?? undefined,
    openAssigned: (item) => { if (item.assignment && item.file) navigate(reviewedFileHref({ ...item.assignment, file_id: item.file.id })) } })
  return <>
    <QuickReviewList data={tool.list.isError ? undefined : tool.list.data} loading={tool.list.isLoading}
      error={tool.error ?? tool.list.error} upload={tool.upload} onFiles={(files) => void tool.uploadFiles(files)}
      onOpen={(item) => void tool.openItem(item)} onDelete={(item) => void tool.removeItem(item)} onRetry={tool.retry} onPage={tool.setOffset}
      onAssign={tool.beginAssignment} view={tool.view} onView={tool.setView} />
    {tool.assignmentItem && <QuickReviewAssignmentDialog key={tool.assignmentItem.id} item={tool.assignmentItem} identity={identity}
      runtime={tool.runtime} loadProjects={fetchProjectCatalogRuntime} viewerHref={reviewedFileHref} catalogueHref={catalogueHref}
      onAssigned={() => void tool.refresh()} onClose={tool.closeAssignment} />}
    <Dialog open={!!tool.selectedId} onOpenChange={(open, event) => { if (!open) { event.cancel(); void tool.closeViewer() } }}>
      <DialogContent showCloseButton={false} className="flex h-[calc(100dvh-32px)] w-[calc(100vw-32px)] max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-none">
        <header className="flex h-14 shrink-0 items-center gap-3 border-b px-4">
          <DialogTitle className="truncate text-sm">Quick Review{!tool.detail.isError && tool.detail.data?.file ? ` › ${tool.detail.data.file.name}` : ''}</DialogTitle>
          <button type="button" className="ml-auto shrink-0 rounded border px-3 py-1.5 text-sm hover:bg-muted focus-visible:outline-2" onClick={() => void tool.closeViewer()}>Close</button>
        </header>
        <DialogDescription className="sr-only">Private single-file review. Saved comments stay with this file.</DialogDescription>
        {tool.detail.isError ? <p role="alert" className="p-6 text-sm">This Quick Review is unavailable.</p>
          : tool.detail.data?.assignment && tool.detail.data.file ? <div className="space-y-4 p-6 text-sm">
            <p>This review is now in {tool.detail.data.assignment.project_name ?? 'its project'} · Part Revision 1.</p>
            <a className="underline" href={reviewedFileHref({ ...tool.detail.data.assignment, file_id: tool.detail.data.file.id })}>Open reviewed file in project</a>
          </div> : tool.detail.data ? <QuickReviewViewer key={tool.detail.data.id} item={tool.detail.data} tool={tool} />
            : <p role="status" className="p-6 text-sm">Opening review…</p>}
      </DialogContent>
    </Dialog>
  </>
}

export function QuickReviews() {
  const { user } = useAuth()
  const { activeOrganizationId } = useOrganization()
  return user && activeOrganizationId ? <PrivateQuickReviews key={`${user.id}:${activeOrganizationId}`}
    identity={{ userId: user.id, organizationId: activeOrganizationId }} /> : null
}
