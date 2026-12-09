import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { KyumiInput } from '@/components/ui/kyumi-forms'
import { displayProjectIdentity } from '@/features/_shared'
import { useQuickReviewAssignment, type QuickReviewAssignmentInput } from './use-quick-review-assignment'

export function QuickReviewAssignmentDialog(props: QuickReviewAssignmentInput) {
  const tool = useQuickReviewAssignment(props)
  const ready = tool.preview.data?.readiness === 'ready'
  const nextDisabled = tool.step === 0 ? !tool.destination || (tool.destination === 'new' && !tool.projectName.trim()) : !tool.partName.trim()
  return <Dialog open onOpenChange={(open, event) => { if (!open) { if (tool.pending) event.cancel(); else props.onClose() } }}>
    <DialogContent className="flex max-h-[calc(100dvh-32px)] flex-col gap-5 overflow-y-auto sm:max-w-[720px]" showCloseButton={false}>
      <header><DialogTitle>{tool.result ? 'Assigned to project' : 'Where does it go?'}</DialogTitle>
        <DialogDescription className="mt-1 truncate">{props.item.file?.name ?? 'Quick Review'} · Saved comments stay with the file</DialogDescription></header>
      {tool.result ? <section className="space-y-4 py-5">
        <p className="font-medium">{tool.result.created_root_release_id ? 'Part Revision 1 · Assembly Revision 1' : 'Part Revision 1 · Unplaced'}</p>
        <p className="text-sm text-muted-foreground">{tool.result.created_root_release_id ? 'Initial baselines created with this Part in the assembly.' : 'The new Part is in the project catalogue. The assembly is unchanged.'}</p>
        <div className="flex flex-wrap gap-4 text-sm underline">
          <a href={props.viewerHref(tool.result)}>Open reviewed file</a>
          <a href={props.catalogueHref(tool.result.project_id)}>Open Part catalogue</a>
        </div>
      </section> : <div className="grid min-h-60 grid-cols-[88px_minmax(0,1fr)] gap-5 sm:grid-cols-[112px_minmax(0,1fr)]">
        <ol aria-label="Assignment steps" className="space-y-3 text-xs text-muted-foreground">
          {['Project', 'Part identity', 'Review'].map((label, index) => <li key={label} aria-current={tool.step === index ? 'step' : undefined}
            className={tool.step === index ? 'font-medium text-foreground' : ''}>{index + 1}. {label}</li>)}
        </ol>
        <div className="min-w-0 space-y-4">
          {tool.step === 0 && <>
            <label className="k-field"><span className="k-field__label">Search projects</span><KyumiInput aria-label="Search projects" value={tool.search} onChange={(event) => tool.setSearch(event.target.value)} /></label>
            <div aria-label="Projects" className="max-h-40 space-y-1 overflow-y-auto rounded border p-1">
              {tool.projects.isLoading && <p role="status" className="p-2 text-sm">Loading projects…</p>}
              {tool.projects.isError && <p role="alert" className="p-2 text-sm">{tool.projects.error.message}</p>}
              {!tool.projects.isLoading && !tool.projects.isError && !tool.projects.data?.items?.length && <p className="p-2 text-sm text-muted-foreground">No matching projects.</p>}
              {!tool.projects.isError && tool.projects.data?.items?.map((project) => <button key={project.id} type="button"
                aria-pressed={tool.destination !== 'new' && tool.destination?.id === project.id}
                onClick={() => tool.choose({ id: project.id, name: displayProjectIdentity(project.name) })}
                className="block w-full truncate rounded px-3 py-2 text-left text-sm hover:bg-muted aria-pressed:bg-muted focus-visible:outline-2">{displayProjectIdentity(project.name)}</button>)}
            </div>
            {(tool.projects.data?.previous_cursor || tool.projects.data?.next_cursor) && <nav aria-label="Project picker pages" className="flex gap-4 text-sm">
              <button disabled={!tool.projects.data.previous_cursor} onClick={() => tool.setCursor(tool.projects.data?.previous_cursor ?? undefined)}>Previous projects</button>
              <button disabled={!tool.projects.data.next_cursor} onClick={() => tool.setCursor(tool.projects.data?.next_cursor ?? undefined)}>More projects</button>
            </nav>}
            {tool.creation.data?.can_create_project && !tool.creation.isError && <Button variant="outline" aria-pressed={tool.destination === 'new'} onClick={() => tool.choose('new')}>New project</Button>}
            {tool.destination === 'new' && <label className="k-field"><span className="k-field__label">Project name</span><KyumiInput aria-label="Project name" maxLength={255} value={tool.projectName} onChange={(event) => tool.setProjectName(event.target.value)} /></label>}
          </>}
          {tool.step === 1 && <>
            <p className="truncate text-sm text-muted-foreground">{tool.destination === 'new' ? tool.projectName : tool.destination?.name} · New Part</p>
            <label className="k-field"><span className="k-field__label">Part name</span><KyumiInput aria-label="Part name" maxLength={255} value={tool.partName} onChange={(event) => tool.setPartName(event.target.value)} /></label>
            <label className="k-field"><span className="k-field__label">Part number <span className="k-field__optional">(optional)</span></span><KyumiInput aria-label="Part number (optional)" maxLength={255} value={tool.partNumber} onChange={(event) => tool.setPartNumber(event.target.value)} /></label>
            <p className="text-sm text-muted-foreground">Initial Part Revision 1</p>
          </>}
          {tool.step === 2 && <>
            <p className="truncate font-medium">{tool.partName} · Part Revision 1</p>
            <p className="truncate text-sm text-muted-foreground">{tool.destination === 'new' ? tool.projectName : tool.destination?.name}</p>
            {tool.preview.isLoading ? <p role="status">Checking destination…</p>
              : tool.preview.isError ? <p role="alert" className="text-sm">{tool.preview.error.message}</p>
                : <>
                  <p className="text-sm">{tool.preview.data?.destination_state === 'initialized'
                    ? 'Adds a new Part to this project; it will be Unplaced and will not change the assembly.'
                    : 'Creates Part Revision 1 and Assembly Revision 1 as initial baselines, with this Part in the assembly.'}</p>
                  <p role="status" className="text-sm text-muted-foreground">{!ready
                    ? 'This file is still processing or not ready. Nothing will move until it is ready.'
                    : tool.preview.data?.can_assign ? 'Ready to assign. The reviewed file and saved comments move together.' : 'Assignment is unavailable with your current access.'}</p>
                </>}
            {tool.error && <p role="alert" className="text-sm text-destructive">{tool.error}</p>}
            {(tool.stale || !ready || tool.preview.isError) && <Button variant="outline" disabled={tool.preview.isFetching} onClick={() => void tool.refreshPreview()}>Refresh destination</Button>}
          </>}
        </div>
      </div>}
      <footer className="flex items-center justify-between gap-3 border-t pt-4">
        <Button variant="ghost" disabled={tool.pending} onClick={props.onClose}>{tool.result ? 'Done' : 'Later'}</Button>
        {!tool.result && <div className="flex gap-2">
          {tool.step > 0 && <Button variant="ghost" disabled={tool.pending} onClick={() => tool.setStep(tool.step - 1)}>Back</Button>}
          {tool.step < 2 ? <Button disabled={nextDisabled} onClick={() => tool.setStep(tool.step + 1)}>Next</Button>
            : <Button disabled={!tool.canCommit} onClick={() => void tool.commit()}>{tool.pending ? 'Assigning…' : 'Assign to project'}</Button>}
        </div>}
      </footer>
    </DialogContent>
  </Dialog>
}
