import { formatDistanceToNow } from 'date-fns'
import { Plus } from 'lucide-react'
import { useFaiReports, type FaiStatus, type FaiDecision } from '@/hooks/use-fai'
import { useFiles } from '@/hooks/use-files'
import { useVersionDisplayMap } from '@/hooks/use-version-display'
import { EMPTY_DISPLAY } from '@/lib/ui-copy'
import { PermissionButton, resolveVersionDisplay, type ProjectPermissionKey } from '@/features/_shared'

interface FaiReportListProps {
  projectId: string
  milestoneId: string
  onCreateNew: () => void
  onSelectReport: (reportId: string) => void
  createPermission: ProjectPermissionKey
  canCreate: boolean
  createDisabledReason?: string
}

const STATUS_LABEL: Record<FaiStatus, string> = {
  draft: 'Draft',
  submitted: 'Submitted',
  approved: 'Approved',
  rejected: 'Rejected',
  superseded: 'Superseded',
}

const STATUS_STYLE: Record<FaiStatus, string> = {
  draft: 'bg-muted text-muted-foreground',
  submitted: 'bg-[var(--k-sev-info-bg)] text-[var(--k-sev-info-rim)]',
  approved: 'bg-kyumi-resolved-bg text-kyumi-resolved',
  rejected: 'bg-kyumi-critical-bg text-kyumi-critical-text',
  superseded: 'bg-muted text-muted-foreground line-through',
}

const DECISION_LABEL: Record<FaiDecision, string> = {
  pass: 'Pass',
  fail: 'Fail',
  pass_with_deviation: 'Pass (deviation)',
  pass_with_waiver: 'Pass (waiver)',
}

const DECISION_STYLE: Record<FaiDecision, string> = {
  pass: 'bg-kyumi-resolved-bg text-kyumi-resolved',
  fail: 'bg-kyumi-critical-bg text-kyumi-critical-text',
  pass_with_deviation: 'bg-kyumi-warning-bg text-kyumi-warning-text',
  pass_with_waiver: 'bg-kyumi-warning-bg text-kyumi-warning-text',
}

export function FaiReportList({
  projectId,
  milestoneId,
  onCreateNew,
  onSelectReport,
  createPermission,
  canCreate,
  createDisabledReason,
}: FaiReportListProps) {
  const { data: reports = [], isLoading } = useFaiReports(projectId, milestoneId)
  const { data: files = [] } = useFiles(projectId)
  // Version-identity contract: rows show the pinning node label ("Rev B") when one
  // exists, else the neutral save identity — never the raw save counter.
  const versionDisplayMap = useVersionDisplayMap(projectId).data

  const versionLabelById = new Map<string, string>()
  for (const f of files) {
    for (const v of f.versions ?? []) {
      versionLabelById.set(v.id, `${f.name} · ${resolveVersionDisplay(v.id, versionDisplayMap, v).label}`)
    }
  }

  return (
    <div className="rounded-xl border border-border bg-background">
      <div className="flex items-center justify-between border-b border-border px-5 py-4">
        <div>
          <h3 className="text-sm font-semibold text-foreground">FAI Reports</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            First Article Inspection records anchored to this milestone
          </p>
        </div>
        <PermissionButton
          type="button"
          permission={createPermission}
          onClick={onCreateNew}
          disabled={!canCreate}
          disabledReason={createDisabledReason}
          deniedReason={createDisabledReason}
          className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-[var(--k-accent-hover)] disabled:cursor-not-allowed disabled:opacity-60"
        >
          <Plus className="h-3.5 w-3.5" />
          New FAI report
        </PermissionButton>
      </div>

      {isLoading ? (
        <div className="px-5 py-8 text-center text-xs text-muted-foreground">Loading FAI reports…</div>
      ) : reports.length === 0 ? (
        <div className="px-5 py-10 text-center">
          <p className="text-sm text-muted-foreground">No FAI reports yet.</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Create one when a drawing revision is ready for inspection.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-muted text-xs font-medium text-muted-foreground">
              <tr>
                <th className="px-5 py-2 text-left">Report</th>
                <th className="px-5 py-2 text-left">Drawing</th>
                <th className="px-5 py-2 text-left">Tool</th>
                <th className="px-5 py-2 text-left">Status</th>
                <th className="px-5 py-2 text-left">Decision</th>
                <th className="px-5 py-2 text-right">Age</th>
              </tr>
            </thead>
            <tbody>
              {reports.map((r) => {
                const versionLabel = versionLabelById.get(r.file_version_id) ?? EMPTY_DISPLAY
                return (
                  <tr
                    key={r.id}
                    onClick={() => onSelectReport(r.id)}
                    className="cursor-pointer border-t border-border hover:bg-muted"
                  >
                    <td className="px-5 py-3 font-medium text-foreground">#{r.report_number}</td>
                    <td className="px-5 py-3 text-muted-foreground">{versionLabel}</td>
                    <td className="px-5 py-3 text-muted-foreground">{r.tool_version}</td>
                    <td className="px-5 py-3">
                      <span className={`inline-flex rounded-md px-2 py-0.5 text-xs font-medium ${STATUS_STYLE[r.status]}`}>
                        {STATUS_LABEL[r.status]}
                      </span>
                    </td>
                    <td className="px-5 py-3">
                      {r.decision ? (
                        <span className={`inline-flex rounded-md px-2 py-0.5 text-xs font-medium ${DECISION_STYLE[r.decision]}`}>
                          {DECISION_LABEL[r.decision]}
                        </span>
                      ) : (
                        <span className="text-xs text-muted-foreground">{EMPTY_DISPLAY}</span>
                      )}
                    </td>
                    <td className="px-5 py-3 text-right text-xs text-muted-foreground">
                      {formatDistanceToNow(new Date(r.created_at), { addSuffix: true })}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
