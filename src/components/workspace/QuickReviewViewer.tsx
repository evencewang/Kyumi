import { MessageSquarePlus } from 'lucide-react'
import { pdfjs } from 'react-pdf'
// Documented heavy-canvas leaf exception: keep PDF/Three out of the shared barrel.
// eslint-disable-next-line no-restricted-imports
import { Canvas2dHost } from '@/features/_shared/canvas/Canvas2dHost'
import { collaborationProjectionToDfmItems, PinCreationForm, ThreadComposer, ThreadMessageRow } from '@/features/dfm'
import { useViewportTool } from '@/features/viewport'
import { QUICK_REVIEW_UNASSIGNED_LINE, useQuickReviewViewer, type QuickReviewItem, type QuickReviewTool } from '@/features/quick-review'
import { LeaderedMarker } from './LeaderedMarker'
import { priorityColor } from './constants'

pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString()

export function QuickReviewViewer({ item, tool }: { item: QuickReviewItem; tool: QuickReviewTool }) {
  const viewer = useQuickReviewViewer({ item, identity: tool.identity, runtime: tool.runtime,
    getArtifacts: tool.ports.getArtifacts, beforeClose: tool.beforeClose, onSaved: tool.refresh })
  const viewport = useViewportTool({ panToolActive: !viewer.armed, repositioning: false })
  const items = viewer.collaboration.data ? collaborationProjectionToDfmItems(viewer.collaboration.data) : []
  const selected = items.find((thread) => thread.id === viewer.selectedThreadId)
  // Quick Review has no 3D viewer while the port runs: the old GLB viewer is
  // gone, the entry is greyed out on the rail and the route redirects home
  // (25 R3, card 4.7). A model shows no preview and takes no pin.
  const isModel = item.file?.file_type === 'cad'
  const artifact = isModel ? undefined : viewer.artifacts.data?.find((entry) => entry.kind === 'original')
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-11 shrink-0 items-center gap-3 border-b px-4 text-xs">
        <span className="text-muted-foreground">{isModel ? '3D' : 'PDF'} · Unassigned</span>
        {viewer.canRaise && !isModel && <button type="button" aria-pressed={viewer.armed} onClick={() => viewer.setArmed(!viewer.armed)}
          disabled={!!viewer.anchor || viewer.saving} className="ml-auto flex items-center gap-1.5 rounded border px-2.5 py-1.5 hover:bg-muted focus-visible:outline-2 disabled:opacity-50" aria-label="Place comment">
          <MessageSquarePlus size={14} />Comment</button>}
        {viewer.armed && <span role="status">Click a point on the {isModel ? 'model' : 'drawing'}.</span>}
      </div>
      <div className="flex min-h-0 flex-1">
        <div className="relative min-w-0 flex-1 overflow-hidden bg-[var(--k-bg-surface)]">
          {item.readiness !== 'ready' ? <div role="status" className="flex h-full flex-col items-center justify-center gap-3 p-8 text-sm">
            <p>{item.readiness === 'error' ? 'File processing failed.' : 'Preparing your file…'}</p>
            {item.progress !== null && <progress aria-label="File processing" value={item.progress} max={100} />}
          </div> : viewer.artifacts.isError ? <div role="alert" className="p-6 text-sm">Could not load this file. <button className="underline" onClick={() => void viewer.artifacts.refetch()}>Try again</button></div>
            : artifact?.artifactUrl ? <Canvas2dHost gestureContainerRef={viewport.gestureContainerRef} drawingRef={viewer.drawingRef}
              zoom={viewport.zoom} pan={viewport.pan} showAsPdf showAsCad={false} activeFileName={item.file?.name}
              resolvedDrawingUrl={artifact.artifactUrl} fileVersionId={viewer.version?.id} pdfNumPages={viewer.pdfPages}
              setPdfNumPages={viewer.setPdfPages} onViewChange={viewport.setDrawingView} fitViewRef={viewport.drawingFitRef}
              crosshair={viewer.armed} onSurfaceClick={viewer.place2d}>
              {viewer.anchor?.shape === 'pin' && <LeaderedMarker anchorX={viewer.anchor.x!} anchorY={viewer.anchor.y!}
                containerRef={viewer.drawingRef} color={priorityColor[viewer.draft.priority]} zoom={viewport.zoom}>
                <span role="img" aria-label="Unsaved comment anchor" className="flex h-6 w-6 items-center justify-center rounded-full border border-dashed border-white text-sm font-semibold text-white"
                  style={{ backgroundColor: priorityColor[viewer.draft.priority] }}>+</span>
              </LeaderedMarker>}
              {items.filter((thread) => thread.shape === 'pin').map((thread) => <LeaderedMarker key={thread.id}
                anchorX={thread.pinX} anchorY={thread.pinY} containerRef={viewer.drawingRef} color={priorityColor[thread.priority]} zoom={viewport.zoom}>
                <button type="button" aria-label={`Open comment ${thread.title}`} onClick={(event) => { event.stopPropagation(); viewer.setSelectedThreadId(thread.id) }}
                  className="flex h-6 w-6 items-center justify-center rounded-full text-xs font-semibold text-white focus-visible:outline-2"
                  style={{ backgroundColor: priorityColor[thread.priority] }}>{thread.pinNumber}</button>
              </LeaderedMarker>)}
            </Canvas2dHost> : <p role="status" className="p-6 text-sm text-muted-foreground">Loading file preview…</p>}
        </div>
        <aside aria-label="Private comments" className="flex w-[340px] shrink-0 flex-col overflow-y-auto border-l bg-[var(--k-bg-raised)] xl:w-[380px]">
          <h2 className="border-b px-4 py-3 text-sm font-medium">Comments <span className="ml-1 text-muted-foreground">{items.length}</span></h2>
          {viewer.error && <p role="alert" className="px-4 py-3 text-sm text-destructive">{viewer.error.message}</p>}
          {viewer.anchor ? <PinCreationForm auxiliaryTools={false} values={viewer.draft} onChange={viewer.setDraft} variant="popover"
            isSubmitting={viewer.saving} onSubmit={() => void viewer.save()} onCancel={() => void viewer.cancelDraft()} />
            : selected ? <section>
              <h3 className="px-4 pt-4 text-sm font-semibold">{selected.title}</h3>
              {selected.rootComment && <ThreadMessageRow message={selected.rootComment} />}
              {selected.comments?.map((comment) => <ThreadMessageRow key={comment.id} message={comment} />)}
              <ThreadComposer ownerUserId={tool.identity.userId} quickReviewItemId={item.id} threadId={selected.id} showVoiceControl={false}
                placeholder="Comment..." ariaLabel="Add a comment"
                disabled={!item.capabilities.can_comment} disabledReason="Comments are unavailable for this review."
                onSend={(body, operationId) => viewer.reply(selected.id, body, operationId)} />
              <button className="m-3 rounded px-2 py-1 text-xs text-muted-foreground hover:bg-muted" onClick={() => viewer.setSelectedThreadId(null)}>All comments</button>
            </section> : <div>
              {viewer.collaboration.isError ? <p role="alert" className="p-4 text-sm">Comments could not be loaded. <button className="underline" onClick={() => void viewer.collaboration.refetch()}>Try again</button></p>
                : items.length ? items.map((thread) => <button key={thread.id} type="button" onClick={() => viewer.setSelectedThreadId(thread.id)}
                  className="block w-full border-b px-4 py-3 text-left text-sm hover:bg-muted focus-visible:outline-2"><span className="mr-2 text-muted-foreground">{thread.pinNumber}</span>{thread.title}</button>)
                  : <p className="px-4 py-6 text-sm text-muted-foreground">
                    {item.capabilities.can_comment && !viewer.canRaise ? QUICK_REVIEW_UNASSIGNED_LINE : 'Place a comment on the file to start your review.'}
                  </p>}
            </div>}
        </aside>
      </div>
    </div>
  )
}
