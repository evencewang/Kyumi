import { FileText, LockKeyhole, RefreshCw, Trash2, Upload } from 'lucide-react'
import { formatQuickReviewSize } from './quick-review-runtime-client'
import { quickReviewVersion, type QuickReviewItem, type QuickReviewPage, type QuickReviewUploadState } from './types'
import { EMPTY_DISPLAY } from '@/lib/ui-copy'

export interface QuickReviewListProps {
  data?: QuickReviewPage
  loading: boolean
  error: Error | null
  upload: QuickReviewUploadState | null
  onFiles: (files: File[]) => void
  onOpen: (item: QuickReviewItem) => void
  onDelete: (item: QuickReviewItem) => void
  onRetry: () => void
  onPage: (offset: number) => void
  onAssign?: (item: QuickReviewItem) => void
  view?: 'unassigned' | 'assigned'
  onView?: (view: 'unassigned' | 'assigned') => void
}

export function QuickReviewList({ data, loading, error, upload, onFiles, onOpen, onDelete, onRetry, onPage, onAssign, view = 'unassigned', onView }: QuickReviewListProps) {
  const busy = !!upload && upload.stage !== 'error'
  return (
    <main className="mx-auto w-full max-w-[1440px] px-6 py-6 text-[var(--k-text-primary)] md:px-10">
      <header className="mb-7 flex items-center justify-between">
        <div><h1 className="text-xl font-semibold">Quick Review</h1>
          <p className="mt-2 flex items-center gap-1.5 text-xs text-[var(--k-text-secondary)]"><LockKeyhole size={13} />Private to you until assigned</p>
        </div>
        <button type="button" onClick={onRetry} className="rounded p-2 hover:bg-muted focus-visible:outline-2" aria-label="Refresh Quick Reviews"><RefreshCw size={16} /></button>
      </header>
      {onView && <nav aria-label="Review lists" className="mb-5 flex gap-5 border-b text-sm">
        <button className="border-b-2 border-transparent pb-3 aria-pressed:border-foreground" aria-pressed={view === 'unassigned'} onClick={() => onView('unassigned')}>Unassigned</button>
        <button className="border-b-2 border-transparent pb-3 aria-pressed:border-foreground" aria-pressed={view === 'assigned'} onClick={() => onView('assigned')}>Recently reviewed</button>
      </nav>}
      {error && <p role="alert" className="mb-4 rounded border border-destructive/30 bg-destructive/5 p-3 text-sm">{error.message}</p>}
      {loading ? <p role="status" className="py-8 text-sm text-muted-foreground">Loading your Quick Reviews…</p> : view === 'unassigned' && data?.capabilities.can_create && (
        <section aria-label="Upload one STEP or PDF" onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => { event.preventDefault(); if (!busy) onFiles(Array.from(event.dataTransfer.files)) }}
          className="mb-8 flex min-h-48 flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-[var(--k-border-default)] bg-[var(--k-bg-raised)] p-6">
          <Upload size={24} className="text-[var(--k-text-tertiary)]" />
          <h2 className="text-base font-medium">Drop a file to review</h2>
          <p className="text-sm text-[var(--k-text-secondary)]">One STEP or PDF, up to {formatQuickReviewSize(data.limits.max_file_size_bytes)}</p>
          <label className="cursor-pointer rounded border px-3 py-1.5 text-sm hover:bg-muted focus-within:outline-2">
            Browse files<input aria-label="Choose a STEP or PDF" type="file" accept=".step,.stp,.pdf" disabled={busy}
              className="sr-only" onChange={(event) => { onFiles(Array.from(event.target.files ?? [])); event.target.value = '' }} />
          </label>
        </section>
      )}
      {upload && <div role={upload.stage === 'error' ? 'alert' : 'status'} className="mb-6 rounded border p-3 text-sm">
        <p className="font-medium">{upload.file.name} <span className="font-normal text-muted-foreground">{formatQuickReviewSize(upload.file.size)}</span></p>
        <p className="mt-1">{upload.error ?? ({ preparing: 'Preparing upload…', uploading: 'Uploading…', processing: 'Starting processing…', error: 'Upload failed.' }[upload.stage])}</p>
        {busy && <progress aria-label="File transfer" className="mt-2 h-1 w-full" />}
        {upload.stage === 'error' && <button className="mt-2 underline" onClick={onRetry}>Try again</button>}
      </div>}
      {data && !data.items.length && !loading && <div className="py-12 text-center">
        <h2 className="text-sm font-medium">{data.capabilities.can_create ? 'No recent reviews' : 'Quick Review is unavailable with your current access'}</h2>
        {data.capabilities.can_create && <p className="mt-2 text-sm text-muted-foreground">{view === 'assigned' ? 'Assigned reviews appear here while you have access to their projects.' : 'Your files stay unassigned for 30 days after you last open or edit them.'}</p>}
      </div>}
      {!!data?.items.length && <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-left text-sm">
          <caption className="mb-3 text-left text-xs font-medium text-muted-foreground">{view === 'assigned' ? 'Recently reviewed' : 'Unassigned'} · {data.total_count}</caption>
          <thead className="border-b text-xs text-muted-foreground"><tr><th className="pb-3 font-normal">File</th><th className="pb-3 font-normal">{view === 'assigned' ? 'Project › Part' : 'Status'}</th><th className="pb-3 font-normal">Size</th>{view !== 'assigned' && <th className="pb-3 font-normal">Expires</th>}<th><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>{data.items.map((item) => <tr key={item.id} className="border-b hover:bg-muted/40">
            <td className="py-4 pr-5"><button type="button" disabled={!item.capabilities.can_open} onClick={() => onOpen(item)}
              aria-label={`Open ${item.file?.name ?? 'pending upload'}`} className="flex max-w-[36vw] items-center gap-2 rounded text-left focus-visible:outline-2 disabled:text-muted-foreground">
              <FileText size={16} className="shrink-0 text-muted-foreground" /><span className="truncate">{item.file?.name ?? 'Pending upload'}</span></button></td>
            <td className="py-4 pr-6">{item.assignment ? <><p>{item.assignment.project_name ?? 'Project'} › {item.assignment.part_name}</p><p className="mt-1 text-xs text-muted-foreground">Part Revision 1{item.assignment.placement === 'unplaced' ? ' · Created unplaced' : ''}</p></>
              : <><span className="capitalize">{item.readiness}</span>{item.progress !== null && item.readiness !== 'ready' && <progress aria-label={`Processing ${item.file?.name ?? 'file'}`} value={item.progress} max={100} className="ml-2 h-1 w-16" />}</>}</td>
            <td className="py-4 pr-6 text-muted-foreground">{quickReviewVersion(item) ? formatQuickReviewSize(quickReviewVersion(item)!.file_size_bytes) : EMPTY_DISPLAY}</td>
            {view !== 'assigned' && <td className="py-4 pr-6 text-muted-foreground"><time dateTime={item.expires_at}>{new Date(item.expires_at).toLocaleDateString()}</time></td>}
            <td className="py-4 text-right">{item.capabilities.can_assign && onAssign && <button type="button" onClick={() => onAssign(item)} aria-label={`Assign ${item.file?.name ?? 'file'} to project`} className="mr-2 rounded border px-2 py-1 text-xs hover:bg-muted focus-visible:outline-2">Assign to project</button>}
              {item.capabilities.can_delete && <button type="button" onClick={() => onDelete(item)} aria-label={`Delete ${item.file?.name ?? 'pending upload'}`} className="rounded p-2 text-muted-foreground hover:bg-muted hover:text-destructive focus-visible:outline-2"><Trash2 size={15} /></button>}</td>
          </tr>)}</tbody>
        </table>
        {data.total_count > data.limit && <nav aria-label="Quick Review pages" className="mt-4 flex justify-end gap-4 text-sm">
          <button disabled={!data.offset} onClick={() => onPage(Math.max(0, data.offset - data.limit))}>Previous</button>
          <button disabled={data.offset + data.items.length >= data.total_count} onClick={() => onPage(data.offset + data.limit)}>Next</button>
        </nav>}
      </div>}
    </main>
  )
}
