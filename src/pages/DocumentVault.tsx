import { useMemo, useState } from 'react'
import { useParams } from 'react-router-dom'
import { Download, FileText, Loader2, Upload } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { EMPTY_DISPLAY } from '@/lib/ui-copy'
import { displayProjectIdentity, getProjectPermissionReason, projectPermissionErrorMessage } from '@/features/_shared'
import { UploadDocumentModal, type UploadDocumentProjectOption } from '@/features/documents'
import { useOrganization } from '@/features/org-context'
import { useAllDocuments, useDownloadDocument, useProjectDocuments, type DocumentRow } from '@/hooks/use-documents'
import { useProjects } from '@/hooks/use-projects'

const filterPills = ['All', 'Engineering', 'Commercial', 'Quality'] as const

const categoryStyles = {
  Engineering: 'bg-kyumi-teal/10 text-kyumi-teal',
  Quality: 'bg-kyumi-warning-bg text-kyumi-warning-text',
  Commercial: 'bg-[var(--k-signal-bg)] text-[var(--k-signal-rim)]',
} as const

const statusStyles = {
  Shared: 'text-kyumi-teal',
  'In Review': 'text-kyumi-warning-text',
  Signed: 'text-kyumi-resolved',
  Draft: 'text-muted-foreground',
} as const

function formatDate(value: string): string {
  return new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric' }).format(new Date(value))
}

export function DocumentVault() {
  const { projectId } = useParams()
  const { activeOrganizationId } = useOrganization()
  const hasActiveTenant = Boolean(activeOrganizationId)
  const [activeFilter, setActiveFilter] = useState<(typeof filterPills)[number]>('All')
  const [uploadOpen, setUploadOpen] = useState(false)
  const projectDocuments = useProjectDocuments(hasActiveTenant ? projectId : undefined)
  const allDocuments = useAllDocuments(hasActiveTenant && !projectId)
  const { data: projects = [], isLoading: projectsLoading } = useProjects(hasActiveTenant)
  const download = useDownloadDocument()
  const isLoading = projectId ? projectDocuments.isLoading : allDocuments.isLoading
  const error = projectId ? projectDocuments.error : allDocuments.error

  const documents = useMemo(
    () => (projectId ? projectDocuments.data ?? [] : allDocuments.data ?? []),
    [allDocuments.data, projectDocuments.data, projectId],
  )

  const uploadProjectOptions = useMemo<UploadDocumentProjectOption[]>(
    () => {
      const writableProjects = projects.filter((project) => project.current_user_permissions.includes('files.write'))
      if (!projectId) {
        return writableProjects.map((project) => ({
          id: project.id,
          name: displayProjectIdentity(project.name),
        }))
      }

      const currentProject = writableProjects.find((project) => project.id === projectId)
      return currentProject ? [{ id: projectId, name: displayProjectIdentity(currentProject.name) }] : []
    },
    [projectId, projects],
  )
  const canUploadDocument = uploadProjectOptions.length > 0
  const uploadDisabledReason = projectId
    ? getProjectPermissionReason('files.write')
    : 'You need upload access to at least one project before uploading controlled documents.'

  const handleDownload = (document: DocumentRow) => {
    download.mutate(document, {
      onError: (downloadError) =>
        toast.error(projectPermissionErrorMessage(downloadError, 'files.read', 'Download failed.')),
    })
  }

  const filteredDocuments = useMemo(
    () =>
      activeFilter === 'All'
        ? documents
        : documents.filter((document) => document.category === activeFilter),
    [activeFilter, documents],
  )

  return (
    <div className="flex-1 overflow-auto p-6">
      <div className="mb-6 flex items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-foreground">Controlled Documents</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {projectId ? 'Controlled documents for this project' : 'Controlled documents across accessible projects'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {filterPills.map((pill) => (
            <button
              key={pill}
              onClick={() => setActiveFilter(pill)}
              className={cn(
                'rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors',
                activeFilter === pill
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-muted text-muted-foreground hover:bg-muted',
              )}
            >
              {pill}
            </button>
          ))}
          <button
            onClick={() => setUploadOpen(true)}
            disabled={projectsLoading || !canUploadDocument}
            title={projectsLoading ? 'Loading upload permissions...' : canUploadDocument ? 'Upload controlled document' : uploadDisabledReason}
            className="ml-2 flex items-center gap-2 rounded-lg bg-primary px-4 py-1.5 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground"
          >
            <Upload className="h-4 w-4" />
            Upload
          </button>
        </div>
      </div>

      <div className="overflow-hidden rounded-xl border border-border bg-background">
        <table className="w-full">
          <thead>
            <tr className="border-b border-border bg-muted/50">
              <th className="px-5 py-3 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">File Name</th>
              <th className="px-5 py-3 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">Project</th>
              <th className="px-5 py-3 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">Category</th>
              <th className="px-5 py-3 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">Rev</th>
              <th className="px-5 py-3 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">Uploaded By</th>
              <th className="px-5 py-3 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">Date</th>
              <th className="px-5 py-3 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">Status</th>
              <th className="px-5 py-3" aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {isLoading && (
              <tr>
                <td colSpan={8} className="px-5 py-10 text-center text-sm text-muted-foreground">
                  <span className="inline-flex items-center gap-3">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Loading controlled documents...
                  </span>
                </td>
              </tr>
            )}

            {error && (
              <tr>
                <td colSpan={8} className="px-5 py-8 text-center text-sm text-kyumi-critical-text">
                  {error.message}
                </td>
              </tr>
            )}

            {!isLoading && !error && filteredDocuments.length === 0 && (
              <tr>
                <td colSpan={8} className="px-5 py-12 text-center text-sm text-muted-foreground">
                  No controlled documents in this view yet.
                </td>
              </tr>
            )}

            {filteredDocuments.map((document, index) => (
              <tr
                key={document.id}
                className={cn(
                  'transition-colors hover:bg-muted',
                  index !== filteredDocuments.length - 1 && 'border-b border-border',
                )}
              >
                <td className="px-5 py-3.5">
                  <div className="flex items-center gap-2.5">
                    <FileText className="h-4 w-4 shrink-0 text-muted-foreground" />
                    <span className="text-sm font-medium text-foreground">{document.file_name}</span>
                  </div>
                </td>
                <td className="px-5 py-3.5 text-sm text-muted-foreground">{displayProjectIdentity(document.project_name)}</td>
                <td className="px-5 py-3.5">
                  <span className={cn('inline-block rounded-full px-2.5 py-0.5 text-xs font-medium', categoryStyles[document.category])}>
                    {document.category}
                  </span>
                </td>
                <td className="px-5 py-3.5 text-sm text-muted-foreground">{document.revision ?? EMPTY_DISPLAY}</td>
                <td className="px-5 py-3.5 text-sm text-muted-foreground">{document.uploader_name}</td>
                <td className="px-5 py-3.5 text-sm text-muted-foreground">{formatDate(document.created_at)}</td>
                <td className="px-5 py-3.5">
                  <span className={cn('text-sm font-medium', statusStyles[document.status])}>
                    {document.status}
                  </span>
                </td>
                <td className="px-5 py-3.5 text-right">
                  {(document.download_available ?? Boolean(document.storage_path)) && (
                    <button
                      onClick={() => handleDownload(document)}
                      disabled={download.isPending}
                      title={`Download ${document.file_name}`}
                      aria-label={`Download ${document.file_name}`}
                      className="rounded-lg border border-border p-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Download className="h-4 w-4" />
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <UploadDocumentModal open={uploadOpen} onOpenChange={setUploadOpen} projects={uploadProjectOptions} />
    </div>
  )
}
