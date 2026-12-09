import {
  formatSaveIdentity,
  orderPartFiles,
  partFileRoleLabel,
} from '@/features/_shared'
import { cn } from '@/lib/utils'
import type { ReviewPackageFile } from '@/types'

interface ReviewPackageFilesPanelProps {
  files: ReviewPackageFile[]
  selectedFileVersionId: string | null | undefined
  onSelectFile: (file: ReviewPackageFile) => void
}

function packageFileVersionIdentity(file: ReviewPackageFile) {
  const label = file.version_label ?? formatSaveIdentity(file)
  if (file.version_node_kind !== 'change') return label
  const state = file.version_node_state?.replaceAll('_', ' ')
  return `${label} · Change${state ? ` · ${state.charAt(0).toUpperCase()}${state.slice(1)}` : ''}`
}

export function ReviewPackageFilesPanel({
  files,
  selectedFileVersionId,
  onSelectFile,
}: ReviewPackageFilesPanelProps) {
  const orderedFiles = orderPartFiles(files)

  return (
    <>
      <div className="border-b border-border px-5 py-4">
        <h2 className="text-sm font-semibold text-foreground">Files</h2>
        <p className="mt-1 text-xs text-muted-foreground">Read only in review</p>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {files.length === 0 ? (
          <p className="px-5 py-8 text-sm text-muted-foreground">No files are pinned to this review.</p>
        ) : orderedFiles.map((file) => (
          <button
            key={file.file_version_id}
            type="button"
            aria-current={selectedFileVersionId === file.file_version_id ? 'true' : undefined}
            onClick={() => onSelectFile(file)}
            className={cn(
              'block w-full border-b border-border px-5 py-3 text-left transition-colors',
              selectedFileVersionId === file.file_version_id
                ? 'bg-accent'
                : 'hover:bg-muted',
            )}
          >
            <span className="flex items-center gap-2 text-sm font-medium text-foreground">
              <span className={cn('h-2 w-2 rounded-full', selectedFileVersionId === file.file_version_id ? 'bg-[#14B8A6]' : 'bg-border')} />
              <span className="truncate">{file.file_name}</span>
            </span>
            <span className="mt-1 block pl-4 text-xs text-muted-foreground">
              {file.file_type.toUpperCase()} · {packageFileVersionIdentity(file)} · {partFileRoleLabel(file.role)}
            </span>
          </button>
        ))}
      </div>
    </>
  )
}
