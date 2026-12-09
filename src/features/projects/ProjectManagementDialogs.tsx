import { KyumiButton } from '@/components/ui/kyumi-actions'
import {
  KyumiDialog,
  KyumiDialogContent,
  KyumiDialogDescription,
  KyumiDialogTitle,
} from '@/components/ui/kyumi-overlays'

import type { ProjectDeletePreview } from './project-deletion-runtime-client'
import type { ProjectDeleteOutcome } from './use-project-actions-tool'
import { ProjectViewProjectGlyph } from './project-view-row'

function countLabel(count: number, singular: string) {
  return `${count} ${count === 1 ? singular : `${singular}s`}`
}

export function ProjectDeleteDialog({
  deleting,
  error,
  onClose,
  onConfirm,
  outcome,
  preview,
  previewLoading,
  projectNames,
}: {
  deleting: boolean
  error: string | null
  onClose: () => void
  onConfirm: () => void
  outcome: ProjectDeleteOutcome | null
  preview: ProjectDeletePreview | null
  previewLoading: boolean
  projectNames: string[]
}) {
  const count = projectNames.length
  const title = count === 1 ? `Delete ${projectNames[0]}?` : `Delete ${count} projects?`
  const confirmLabel = count === 1 ? 'Delete project' : `Delete ${count} projects`
  const counts = preview
    ? `${countLabel(preview.definitionCount, 'part')}, ${countLabel(preview.fileCount, 'file')} and ${countLabel(preview.openThreadCount, 'open issue')} are removed.`
    : 'Project contents are removed.'
  const statusOnly = outcome?.state === 'checking' || outcome?.state === 'requested'
  const resultMessage = statusOnly
    ? outcome.state === 'checking'
      ? 'The deletion result is unknown. Check the same request before doing anything else.'
      : 'The deletion is still being checked.'
    : null

  return (
    <KyumiDialog disablePointerDismissal open onOpenChange={(open) => { if (!open && !deleting) onClose() }}>
      <KyumiDialogContent className="k-project-delete-dialog" forceBackdrop overlayClassName="k-project-delete-overlay" showCloseButton={false} tone="destructive">
        <header className="k-project-dialog-heading">
          <ProjectViewProjectGlyph />
          <KyumiDialogTitle>{title}</KyumiDialogTitle>
        </header>
        <KyumiDialogDescription className="k-project-delete-copy">
          {previewLoading ? 'Checking project contents…' : counts} This can’t be undone. Archiving keeps it and takes it off the list.
        </KyumiDialogDescription>
        {resultMessage ? <p className="k-project-delete-result" role="status">{resultMessage}</p> : null}
        {error ? <p className="k-project-sheet-error" role="alert">{error}</p> : null}
        <footer className="k-project-sheet-actions">
          <KyumiButton disabled={deleting} onClick={onClose} variant="ghost">Cancel</KyumiButton>
          <KyumiButton disabled={deleting || previewLoading || (!preview && !statusOnly)} onClick={onConfirm} variant="danger">{statusOnly ? 'Check status' : confirmLabel}</KyumiButton>
        </footer>
      </KyumiDialogContent>
    </KyumiDialog>
  )
}
