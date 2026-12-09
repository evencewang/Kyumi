import { useRef, useState } from 'react'
import { Loader2, Upload } from 'lucide-react'
import { toast } from 'sonner'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  projectPermissionErrorMessage,
  UNSET_CHOICE,
  type DeliberateChoice,
} from '@/features/_shared'
import { useUploadDocument, type DocumentCategory } from '@/hooks/use-documents'
import {
  assertAuthIdentityUnchanged,
  captureAuthIdentity,
  isAuthIdentityChangedError,
} from '@/lib/auth-identity'

const DOCUMENT_CATEGORIES: DocumentCategory[] = ['Engineering', 'Quality', 'Commercial']

export interface UploadDocumentProjectOption {
  id: string
  name: string
}

interface UploadDocumentModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Target scope; with more than one option the user picks the project. */
  projects: UploadDocumentProjectOption[]
}

export function UploadDocumentModal({ open, onOpenChange, projects }: UploadDocumentModalProps) {
  const upload = useUploadDocument()
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [category, setCategory] = useState<DeliberateChoice<DocumentCategory>>(UNSET_CHOICE)
  const [revision, setRevision] = useState('')
  const [selectedProjectId, setSelectedProjectId] = useState('')

  const targetProjectId = projects.length === 1 ? projects[0].id : selectedProjectId
  const canSubmit = projects.length > 0 && !!file && !!targetProjectId && !!category && !upload.isPending

  const resetForm = () => {
    setFile(null)
    setCategory(UNSET_CHOICE)
    setRevision('')
    setSelectedProjectId('')
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) resetForm()
    onOpenChange(nextOpen)
  }

  const handleSubmit = async () => {
    if (!file || !targetProjectId || !category) return
    const identity = captureAuthIdentity()
    try {
      await upload.mutateAsync({ projectId: targetProjectId, file, category, revision })
      assertAuthIdentityUnchanged(identity)
      toast.success(`Uploaded ${file.name}`)
      resetForm()
      onOpenChange(false)
    } catch (error) {
      if (isAuthIdentityChangedError(error)) return
      toast.error(projectPermissionErrorMessage(error, 'files.write', 'Upload failed.'))
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Upload controlled document</DialogTitle>
          <DialogDescription>
            The file is stored with the project and visible to everyone with access to it.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {projects.length !== 1 && (
            <div className="space-y-1.5">
              <Label htmlFor="upload-document-project">Project</Label>
              <select
                id="upload-document-project"
                value={selectedProjectId}
                onChange={(event) => setSelectedProjectId(event.target.value)}
                className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <option value="">{projects.length ? 'Select a project...' : 'No writable projects'}</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="upload-document-file">File</Label>
            <Input
              id="upload-document-file"
              ref={fileInputRef}
              type="file"
              onChange={(event) => setFile(event.target.files?.[0] ?? null)}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="upload-document-category">Category</Label>
              <select
                id="upload-document-category"
                value={category}
                onChange={(event) => setCategory(event.target.value as DocumentCategory)}
                className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <option value="">Choose a category…</option>
                {DOCUMENT_CATEGORIES.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="upload-document-revision">Revision (optional)</Label>
              <Input
                id="upload-document-revision"
                value={revision}
                onChange={(event) => setRevision(event.target.value)}
                placeholder="e.g. A"
              />
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => handleOpenChange(false)} disabled={upload.isPending}>
            Cancel
          </Button>
          <Button onClick={handleSubmit} disabled={!canSubmit}>
            {upload.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
            Upload
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
