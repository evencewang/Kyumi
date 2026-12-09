import { useNavigate, useParams } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'
import { BreadcrumbNav } from '@/components/layout/BreadcrumbNav'
import { FaiReportDetail } from '@/components/fai/FaiReportDetail'
import { useFaiReport } from '@/hooks/use-fai'
import { useProject } from '@/hooks/use-projects'

export function FaiReportDetailPage() {
  const { projectId, reportId } = useParams<{ projectId: string; reportId: string }>()
  const navigate = useNavigate()

  const { data: project } = useProject(projectId)
  const { data: report } = useFaiReport(reportId)

  if (!projectId || !reportId) {
    return (
      <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
        Missing project or report id.
      </div>
    )
  }

  const milestoneHref = report
    ? `/project/${projectId}/milestone/${report.milestone_id}`
    : `/project/${projectId}`

  return (
    <>
      <BreadcrumbNav
        items={[
          { label: 'kyumi', href: '/' },
          { label: 'Projects', href: '/projects' },
          { label: project?.name ?? 'Project', href: `/project/${projectId}` },
          { label: 'FAI', href: milestoneHref },
          { label: report ? `Report #${report.report_number}` : 'Report' },
        ]}
      />

      <div className="border-b border-border bg-background px-4 py-2">
        <button
          type="button"
          onClick={() => navigate(milestoneHref)}
          className="inline-flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-primary"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to milestone
        </button>
      </div>

      <FaiReportDetail projectId={projectId} reportId={reportId} />
    </>
  )
}
