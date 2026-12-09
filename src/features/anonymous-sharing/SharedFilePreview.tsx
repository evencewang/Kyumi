import { useQuery } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { useAuth } from '@/hooks/use-auth'
import { AnonymousSnapshotDrawingViewport } from './AnonymousSnapshotDrawingViewport'
import { readSharedResource } from './share-api'
import { SharedPinComposer, type SharedPinDraft } from './SharedPinComposer'
import type { ShareSession, SharedFile, SharedIssue } from './share-types'

export interface SharedModelRendererProps {
  session: ShareSession
  file: SharedFile
  issues: SharedIssue[]
  canComment: boolean
  onPinDraft: (draft: SharedPinDraft | null) => void
  onOpenIssue: (issueId: string) => void
}
export function SharedFilePreview({ session, file, issues, canComment, occurrenceId, onChanged, renderModel }: {
  session: ShareSession; file: SharedFile; issues: SharedIssue[]; canComment: boolean; occurrenceId: string; onChanged: () => void
  renderModel: (props: SharedModelRendererProps) => ReactNode
}) {
  const { user } = useAuth()
  const [page, setPage] = useState(0)
  const [draft, setDraft] = useState<SharedPinDraft | null>(null)
  const canPlacePin = canComment && (file.role === 'model' || file.role === 'drawing')
  const model = file.role === 'model' || file.file_type === 'cad'
  const preview = useQuery({
    queryKey: ['share-preview', user?.id, session.capability, session.visitor_token, file.file_version_id, page],
    meta: { organizationIndependent: true },
    queryFn: ({ signal }) => readSharedResource(session, file.file_version_id, 'display', signal, page), enabled: !model, retry: false,
  })
  const openIssue = (id: string) => {
    const element = document.getElementById(`shared-issue-${id}`)
    element?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); element?.focus()
  }
  const pins = issues.flatMap((issue) => (issue.pins ?? []).filter((pin) => pin.file_version_id === file.file_version_id && pin.shape === 'pin' && (pin.page_number ?? 1) === page + 1 && pin.x_percent !== null && pin.y_percent !== null).map((pin) => ({ id: issue.id, title: issue.title, x: pin.x_percent!, y: pin.y_percent! })))
  return <div className="relative h-full min-h-[24rem]">
    {model ? renderModel({ session, file, issues, canComment: canPlacePin, onPinDraft: setDraft, onOpenIssue: openIssue })
      : preview.error ? <p role="alert" className="p-6">{preview.error.message}</p>
      : !preview.data ? <p role="status" className="p-6">Loading preview…</p>
      : <>
        <AnonymousSnapshotDrawingViewport key={page} fileVersionId={file.file_version_id} fileName={file.file_name} mimeType={preview.data.mime_type} url={preview.data.url} pins={pins} canPlacePin={canPlacePin} onOpenPin={openIssue} onPlacePin={(x, y, cancel) => setDraft({ position: { page: page + 1, x_percent: x, y_percent: y }, cancel })} />
        {(preview.data.page_count ?? 1) > 1 ? <div className="absolute right-3 top-3 flex items-center gap-2 rounded border bg-background p-2" aria-label="Shared drawing pages">
          <button disabled={page === 0 || Boolean(draft)} onClick={() => setPage(page - 1)}>Previous page</button><span>Page {page + 1} of {preview.data.page_count}</span><button disabled={page + 1 >= (preview.data.page_count ?? 1) || Boolean(draft)} onClick={() => setPage(page + 1)}>Next page</button>
        </div> : null}
      </>}
    {draft && canPlacePin ? <SharedPinComposer session={session} fileVersionId={file.file_version_id} occurrenceId={occurrenceId} draft={draft} onClose={() => setDraft(null)} onPublished={onChanged} /> : null}
  </div>
}
