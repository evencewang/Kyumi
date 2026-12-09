import { useMemo, useState } from 'react'
import { Loader2, X } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import {
  FAI_WRITE_PERMISSION_REASON,
  UNSET_CHOICE,
  isProjectPermissionDeniedError,
  PermissionButton,
  projectPermissionErrorMessage,
  resolveVersionDisplay,
  type ProjectPermissionKey,
  type DeliberateChoice,
} from '@/features/_shared'
import { useCreateFaiReport } from '@/hooks/use-fai'
import { useFiles } from '@/hooks/use-files'
import { useVersionDisplayMap } from '@/hooks/use-version-display'

interface NewFaiReportModalProps {
  projectId: string
  milestoneId: string
  createPermission: ProjectPermissionKey
  canCreate: boolean
  createDisabledReason?: string
  onClose: () => void
  onCreated: (reportId: string) => void
}

const TOOL_VERSIONS = ['T1', 'T2', 'T3'] as const

const inputCls =
  'mt-1.5 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm focus:border-primary focus:outline-none'

const labelCls =
  'flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-muted-foreground'

export function NewFaiReportModal({
  projectId,
  milestoneId,
  createPermission,
  canCreate,
  createDisabledReason,
  onClose,
  onCreated,
}: NewFaiReportModalProps) {
  const { data: files = [] } = useFiles(projectId)
  const createReport = useCreateFaiReport()
  // Version-identity contract: picker options show the pinning node label ("Rev B") when
  // one exists, else the timed save identity — never the raw save counter.
  const versionDisplayMap = useVersionDisplayMap(projectId).data

  const versionOptions = useMemo(() => {
    const out: Array<{ versionId: string; label: string; createdAt: string }> = []
    for (const f of files) {
      for (const v of f.versions ?? []) {
        out.push({
          versionId: v.id,
          label: `${f.name} · ${resolveVersionDisplay(v.id, versionDisplayMap, v, { withTime: true }).label}`,
          createdAt: v.created_at,
    })
      }
    }
    return out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
  }, [files, versionDisplayMap])

  const [fileVersionId, setFileVersionId] = useState<string>('')
  const [toolVersion, setToolVersion] = useState<DeliberateChoice<(typeof TOOL_VERSIONS)[number]>>(UNSET_CHOICE)

  const isPending = createReport.isPending
  const canSubmit = !!fileVersionId && !!toolVersion && !isPending && canCreate

  const handleSubmit = async () => {
    if (!canCreate) {
      toast.error(createDisabledReason ?? FAI_WRITE_PERMISSION_REASON)
      return
    }
    if (!fileVersionId || !toolVersion) return
    try {
      const report = await createReport.mutateAsync({
        projectId,
        milestoneId,
        fileVersionId,
        externalContactId: null,
        toolVersion,
      })
      toast.success(`FAI report #${report.report_number} created.`)
      onCreated(report.id)
    } catch (err) {
      toast.error(
        isProjectPermissionDeniedError(err)
          ? FAI_WRITE_PERMISSION_REASON
          : projectPermissionErrorMessage(err, 'threads.write', 'Could not create FAI report.'),
      )
    }
  }

  return (
    <>
      <button
        type="button"
        aria-label="Close"
        className="animate-popover-in-200 fixed inset-0 z-40 cursor-default bg-black/30"
        onClick={onClose}
        disabled={isPending}
      />
      <div
        className="animate-popover-in-250 fixed left-1/2 top-1/2 z-50 flex w-full max-w-md -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border border-border bg-background shadow-xl"
      >
        <div className="flex items-start justify-between border-b border-border px-6 pt-6 pb-4">
          <div>
            <h3 className="text-lg font-semibold text-foreground">New FAI Report</h3>
            <p className="mt-1 text-xs text-muted-foreground">
              Anchor an inspection to a drawing revision and manufacturing partner.
            </p>
          </div>
          <button
            onClick={onClose}
            disabled={isPending}
            className="rounded p-1 text-muted-foreground hover:bg-muted disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="px-6 py-5 space-y-4">
          <div>
            <label className={labelCls}>Drawing revision</label>
            {versionOptions.length === 0 ? (
              <p className="mt-1.5 rounded-lg border border-kyumi-warning bg-kyumi-warning-bg px-3 py-2 text-xs text-kyumi-warning-text">
                No drawing files uploaded yet. Upload a drawing in the workspace first.
              </p>
            ) : (
              <select
                value={fileVersionId}
                onChange={(e) => setFileVersionId(e.target.value)}
                className={inputCls}
              >
                <option value="">Select a revision…</option>
                {versionOptions.map((v) => (
                  <option key={v.versionId} value={v.versionId}>
                    {v.label}
                  </option>
                ))}
              </select>
            )}
          </div>

          <fieldset>
            <legend className={labelCls}>Tool version</legend>
            <div className="mt-1.5 flex gap-2">
              {TOOL_VERSIONS.map((tv) => (
                <button
                  key={tv}
                  type="button"
                  aria-pressed={toolVersion === tv}
                  onClick={() => setToolVersion(tv)}
                  className={cn(
                    'flex-1 rounded-lg border px-3 py-2 text-sm font-medium transition-colors',
                    toolVersion === tv
                      ? 'border-primary bg-accent text-primary'
                      : 'border-border bg-background text-muted-foreground hover:border-primary/40',
                  )}
                >
                  {tv}
                </button>
              ))}
            </div>
          </fieldset>
        </div>

        <div className="flex justify-end gap-2 border-t border-border px-6 py-4">
          <button
            onClick={onClose}
            disabled={isPending}
            className="rounded-lg border border-border px-4 py-2 text-sm text-muted-foreground hover:bg-muted disabled:opacity-40"
          >
            Cancel
          </button>
          <PermissionButton
            type="button"
            permission={createPermission}
            onClick={handleSubmit}
            disabled={!canSubmit}
            disabledReason={!canCreate ? createDisabledReason : undefined}
            deniedReason={createDisabledReason}
            className={cn(
              'inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors',
              !canSubmit
                ? 'cursor-not-allowed bg-muted text-muted-foreground'
                : 'bg-primary text-primary-foreground hover:bg-[var(--k-accent-hover)]',
            )}
          >
            {isPending ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Creating…
              </>
            ) : (
              'Create report'
            )}
          </PermissionButton>
        </div>
      </div>
    </>
  )
}
