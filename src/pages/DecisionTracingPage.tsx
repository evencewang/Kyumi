import { useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { AlertCircle, ArrowLeft, CheckCircle2, Download, Loader2, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import {
  useGenerateProjectTimelineReport,
  useLatestProjectTimelineReport,
  useReportRun,
} from '@/hooks/use-dfm-reports'
import { useProject } from '@/hooks/use-projects'
import { useAuth } from '@/hooks/use-auth'
import { useConfirm } from '@/hooks/use-confirm'
import { BreadcrumbNav } from '@/components/layout/BreadcrumbNav'
import { KyumiAiIcon } from '@/components/ui/KyumiAiIcon'
import { cn } from '@/lib/utils'
import { exportReportPdf, isTerminalReportStatus, type ReportRun } from '@/lib/report-api'
import {
  isAiError,
  labelFromKey,
  timelineMarkersFromEvents,
  parseAiResult,
  reportPayloadFromRun,
  runStatusCopy,
  statusTone,
  text,
  type MilestonePlanSnapshot,
} from '@/lib/report-parsing'
import { TracingHero } from '@/components/tracing/TracingHero'
import { MilestoneTimeline } from '@/components/tracing/MilestoneTimeline'
import { DecisionLog } from '@/components/tracing/DecisionLog'
import { AskKyumiPanel } from '@/components/tracing/AskKyumiPanel'
import {
  DECISION_TRACING_PERMISSION_REASON,
  PermissionButton,
  projectPermissionErrorMessage,
  ReadErrorState,
  useProjectPermissionContext,
} from '@/features/_shared'
import { useReportFreshness } from '@/features/reports'
import { ChronoTimeline, type ChronoTimelineHandle } from '@/components/tracing/ChronoTimeline'
import {
  ExecutiveSummarySection,
  FollowUpsSection,
  KeyEventsSection,
  OpenRisksSection,
  SectionCard,
} from '@/components/tracing/TracingSummarySections'

const PAGE_TITLE = 'Engineering Decision Tracing'

function MilestonePlanInline({ milestonePlan }: { milestonePlan: MilestonePlanSnapshot }) {
  const current = milestonePlan.current
  if (!current) return null

  const progress = current.index && milestonePlan.totalCount
    ? `${current.index}/${milestonePlan.totalCount}`
    : milestonePlan.totalCount
      ? `${milestonePlan.completedCount}/${milestonePlan.totalCount}`
      : null
  const showLabel = !!current.label && current.label.toLowerCase() !== current.code.toLowerCase()

  return (
    <span className="inline-flex items-center gap-2 rounded-lg border border-kyumi-teal bg-kyumi-teal-light py-1 pl-1.5 pr-2">
      <span className="rounded-md bg-kyumi-teal px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white">
        {current.code}
      </span>
      <span className="text-[11px] font-semibold leading-none">
        <span className="uppercase tracking-[0.12em] text-kyumi-teal">Milestone plan</span>
        {progress && <span className="ml-1 text-kyumi-teal">· {progress}</span>}
        {showLabel && <span className="ml-1 font-medium text-foreground">· {current.label}</span>}
      </span>
      <span className="rounded-full border border-kyumi-teal bg-background px-2 py-0.5 text-[10px] font-semibold text-kyumi-teal">
        {labelFromKey(current.status)}
      </span>
    </span>
  )
}

function StatusBadge({ status, aiOnlyFailure }: { status: string; aiOnlyFailure?: boolean }) {
  if (aiOnlyFailure) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-kyumi-warning bg-kyumi-warning-bg px-3 py-1 text-xs font-semibold text-kyumi-warning-text">
        <CheckCircle2 className="h-3.5 w-3.5" />
        Report ready · Kyumi AI unavailable
      </span>
    )
  }
  return (
    <span className={cn(
      'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold',
      statusTone[status] ?? statusTone.queued,
    )}>
      {status === 'succeeded' ? <CheckCircle2 className="h-3.5 w-3.5" /> : status === 'failed' ? <AlertCircle className="h-3.5 w-3.5" /> : <Loader2 className="h-3.5 w-3.5 animate-spin" />}
      {runStatusCopy(status)}
    </span>
  )
}

export function DecisionTracingPage() {
  const { projectId } = useParams()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const reportRunId = searchParams.get('run')
  const { session } = useAuth()

  const selectedRun = useReportRun(reportRunId)
  const selectedReportRun = (selectedRun.data as ReportRun | undefined) ?? null
  const project = useProject(projectId)
  const latestRun = useLatestProjectTimelineReport(projectId)
  const latestSucceededRun = useLatestProjectTimelineReport(projectId, { succeededOnly: true })
  const generateReport = useGenerateProjectTimelineReport()
  const projectPermissions = useProjectPermissionContext()
  const canManageReviews = projectPermissions.can('reviews.manage')
  const generateDisabledReason = canManageReviews ? undefined : DECISION_TRACING_PERMISSION_REASON
  useReportFreshness({
    projectId,
    userId: session?.user?.id,
  })

  const latestAnyReportRun = (latestRun.data as ReportRun | null | undefined) ?? null
  const latestSucceededReportRun = (latestSucceededRun.data as ReportRun | null | undefined) ?? null
  const selectedRunMatchesProject = !!selectedReportRun && selectedReportRun.project_id === projectId
  const fallbackRun = latestAnyReportRun && !isTerminalReportStatus(latestAnyReportRun.status)
    ? latestAnyReportRun
    : latestSucceededReportRun ?? latestAnyReportRun
  const reportRun: ReportRun | null = reportRunId
    ? (selectedRunMatchesProject ? selectedReportRun : null)
    : fallbackRun

  const reportQueryLoading = reportRunId
    ? selectedRun.isLoading
    : latestRun.isLoading || (!fallbackRun && latestSucceededRun.isLoading)
  const reportQueryError = reportRunId ? selectedRun.error : latestRun.error
  const reportQueryRetrying = reportRunId
    ? selectedRun.isFetching
    : latestRun.isFetching || latestSucceededRun.isFetching
  const retryReportRead = () => {
    if (reportRunId) {
      void selectedRun.refetch()
      return
    }
    void Promise.all([latestRun.refetch(), latestSucceededRun.refetch()])
  }

  const payload = useMemo(() => reportPayloadFromRun(reportRun), [reportRun])
  const aiResult = useMemo(() => parseAiResult(reportRun), [reportRun])
  const aiFailedButPayloadExists = isAiError(reportRun) && !!payload
  const reportGenerationInProgress = !!reportRun && !isTerminalReportStatus(reportRun.status)

  const eventsById = useMemo(() => {
    const map = new Map<string, NonNullable<typeof payload>['events'][number]>()
    for (const event of payload?.events ?? []) map.set(event.eventId, event)
    return map
  }, [payload])
  const timelineMarkers = useMemo(() => timelineMarkersFromEvents(payload?.events ?? []), [payload])
  const milestoneCodes = useMemo(
    () => (payload?.milestonePlan?.milestones ?? []).map((milestone) => milestone.code),
    [payload],
  )

  const chronoRef = useRef<ChronoTimelineHandle>(null)
  const decisionsRef = useRef<HTMLDivElement>(null)
  const scrollToEvent = (eventId: string) => chronoRef.current?.scrollToEvent(eventId)

  const confirm = useConfirm()
  const [pdfPending, setPdfPending] = useState(false)
  const [hasDownloaded, setHasDownloaded] = useState(false)
  const pdfLockRef = useRef(false)

  const projectName = text(payload?.project.name) ?? project.data?.name ?? 'Project'
  const generateDisabled = !projectId || generateReport.isPending || reportGenerationInProgress || !canManageReviews
  const canExportPdf = !!payload && (reportRun?.status === 'succeeded' || aiFailedButPayloadExists)
  const pdfDisabled = pdfPending || generateReport.isPending || reportGenerationInProgress || !canManageReviews

  const handleGenerate = async (includeAi = true) => {
    if (!canManageReviews) {
      toast.error(generateDisabledReason ?? DECISION_TRACING_PERMISSION_REASON)
      return
    }
    if (generateDisabled || !projectId) return
    try {
      if (reportRun && aiResult) {
        const ok = await confirm({
          title: 'Regenerate report?',
          description: 'A fresh snapshot and Kyumi AI synthesis will replace the current view. The previous run stays in the report history.',
          confirmLabel: 'Regenerate',
        })
        if (!ok) return
      }
      const run = await generateReport.mutateAsync({ projectId, includeAi })
      const nextSearchParams = new URLSearchParams(searchParams)
      nextSearchParams.set('run', run.id)
      setSearchParams(nextSearchParams)
      toast.success(run.status === 'succeeded' ? 'Decision tracing report generated.' : 'Decision tracing report generation started.')
    } catch (error) {
      toast.error(projectPermissionErrorMessage(error, 'reviews.manage', 'Could not generate the decision tracing report.', DECISION_TRACING_PERMISSION_REASON))
    }
  }

  const handleDownloadPdf = async () => {
    if (!canManageReviews) {
      toast.error(generateDisabledReason ?? DECISION_TRACING_PERMISSION_REASON)
      return
    }
    if (pdfLockRef.current || pdfDisabled || !reportRun || !payload) return
    const accessToken = session?.access_token
    if (!accessToken) {
      toast.error('Sign in again to download this report.')
      return
    }

    pdfLockRef.current = true
    setPdfPending(true)
    try {
      if (!aiResult && !aiFailedButPayloadExists) {
        const ok = await confirm({
          title: 'Download without Kyumi AI analysis?',
          description: 'Kyumi AI synthesis has not been generated for this report. The PDF will contain only the deterministic timeline data.',
          confirmLabel: 'Download without Kyumi AI',
        })
        if (!ok) return
      }
      if (hasDownloaded) {
        const ok = await confirm({
          title: 'Re-download report?',
          description: 'This report has already been downloaded in this session. Do you want to download a new copy?',
          confirmLabel: 'Download again',
        })
        if (!ok) return
      }

      let objectUrl: string | null = null
      try {
        const blob = await exportReportPdf(reportRun.id, accessToken, { includeAi: !!aiResult })
        objectUrl = URL.createObjectURL(blob)
        const safeName = (value: string) => value.replace(/[^\w\s-]/g, '').trim()
        const anchor = document.createElement('a')
        anchor.href = objectUrl
        anchor.download = `Kyumi - ${safeName(PAGE_TITLE)} - ${safeName(projectName)}.pdf`
        document.body.appendChild(anchor)
        anchor.click()
        document.body.removeChild(anchor)
        setHasDownloaded(true)
        toast.success('Report PDF downloaded.')
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'Failed to download PDF.')
      } finally {
        if (objectUrl) setTimeout(() => URL.revokeObjectURL(objectUrl!), 1500)
      }
    } finally {
      pdfLockRef.current = false
      setPdfPending(false)
    }
  }

  if (!projectId) {
    return (
      <div className="mx-auto max-w-3xl px-6 py-16">
        <div className="rounded-2xl border border-kyumi-critical bg-background p-8 text-center shadow-sm">
          <AlertCircle className="mx-auto h-8 w-8 text-red-500" />
          <h1 className="mt-4 text-xl font-semibold text-foreground">Report route is missing context</h1>
          <p className="mt-2 text-sm text-muted-foreground">Open decision tracing from a project workspace.</p>
          <button
            type="button"
            onClick={() => navigate('/projects')}
            className="mt-6 rounded-lg border border-border px-4 py-2 text-sm font-medium text-[var(--k-text-secondary)] hover:bg-muted"
          >
            Back to projects
          </button>
        </div>
      </div>
    )
  }

  return (
    <>
      <BreadcrumbNav
        items={[
          { label: 'kyumi', href: '/' },
          { label: 'Projects', href: '/projects' },
          { label: projectName, href: `/project/${projectId}` },
          { label: PAGE_TITLE },
        ]}
        actions={payload?.milestonePlan ? (
          <MilestonePlanInline milestonePlan={payload.milestonePlan} />
        ) : undefined}
      />

      <div className="flex-1 overflow-auto bg-background">
        <div className="mx-auto max-w-5xl space-y-4 px-6 py-8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <Link to={`/project/${projectId}`} className="inline-flex items-center gap-2 text-sm font-medium text-muted-foreground hover:text-primary">
                <ArrowLeft className="h-4 w-4" />
                Back to workspace
              </Link>
              <h1 className="mt-3 flex items-center gap-2 text-2xl font-semibold tracking-[-0.02em] text-foreground">
                {PAGE_TITLE}
                <span className="inline-flex items-center gap-1 rounded-full border border-kyumi-teal bg-kyumi-teal-light px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-kyumi-teal dark:text-foreground">
                  <KyumiAiIcon className="h-3 w-3" /> Kyumi AI
                </span>
              </h1>
              <p className="mt-1 text-sm text-muted-foreground">{projectName}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {reportRun && <StatusBadge status={reportRun.status} aiOnlyFailure={aiFailedButPayloadExists} />}
              <PermissionButton
                type="button"
                permission="reviews.manage"
                onClick={() => { void handleGenerate(true) }}
                disabled={generateDisabled}
                disabledReason={generateDisabledReason}
                deniedReason={generateDisabledReason}
                className="inline-flex h-9 items-center gap-2 rounded-lg bg-primary px-3.5 text-sm font-semibold text-primary-foreground transition-colors hover:bg-[var(--k-accent-hover)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {generateReport.isPending || reportGenerationInProgress
                  ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  : <RefreshCw className="h-3.5 w-3.5" />}
                {reportRun ? 'Regenerate' : 'Generate report'}
              </PermissionButton>
              {canExportPdf && (
                <PermissionButton
                  type="button"
                  permission="reviews.manage"
                  onClick={() => { void handleDownloadPdf() }}
                  disabled={pdfDisabled}
                  disabledReason={!canManageReviews ? generateDisabledReason : undefined}
                  deniedReason={generateDisabledReason}
                  className="inline-flex h-9 items-center gap-2 rounded-lg border border-border bg-background px-3.5 text-sm font-semibold text-foreground transition-colors hover:border-primary hover:text-primary disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {pdfPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                  Export PDF
                </PermissionButton>
              )}
            </div>
          </div>

          {reportQueryLoading && !payload && (
            <div className="flex items-center gap-3 rounded-2xl border border-border bg-background px-5 py-4 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading decision tracing report…
            </div>
          )}

          {reportQueryError != null && !payload && (
            <ReadErrorState
              title="Could not load the report"
              error={reportQueryError}
              retrying={reportQueryRetrying}
              onRetry={retryReportRead}
            />
          )}

          {!reportQueryLoading && reportQueryError == null && !reportRun && (
            <div className="rounded-2xl border border-dashed border-border bg-background px-6 py-14 text-center">
              <KyumiAiIcon className="mx-auto h-8 w-8" />
              <h2 className="mt-3 text-lg font-semibold text-foreground">No decision tracing report yet</h2>
              <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
                Generate a report to trace this part's engineering decisions - who made them, what changed, and what the takeaways were.
              </p>
              <PermissionButton
                type="button"
                permission="reviews.manage"
                onClick={() => { void handleGenerate(true) }}
                disabled={generateDisabled}
                disabledReason={generateDisabledReason}
                deniedReason={generateDisabledReason}
                className="mt-5 inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground hover:bg-[var(--k-accent-hover)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {generateReport.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <KyumiAiIcon className="h-4 w-4" />}
                Generate report
              </PermissionButton>
            </div>
          )}

          {reportRun?.status === 'failed' && !aiFailedButPayloadExists && !payload && (
            <div className="flex items-start gap-3 rounded-2xl border border-kyumi-critical bg-kyumi-critical-bg px-5 py-4 text-sm text-kyumi-critical-text" role="alert">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                <p className="font-semibold">Report generation failed</p>
                <p className="mt-1">{reportRun.error_message ?? 'Regenerate to try again.'}</p>
              </div>
            </div>
          )}

          {payload && (
            <>
              <TracingHero payload={payload} generatedAt={reportRun?.completed_at ?? null} projectId={projectId} />

              {payload.milestonePlan && payload.milestonePlan.milestones.length > 0 && (
                <MilestoneTimeline
                  milestonePlan={payload.milestonePlan}
                  markers={timelineMarkers}
                  onMarkerClick={scrollToEvent}
                />
              )}

              {reportRun?.status === 'succeeded' && (
                <AskKyumiPanel
                  reportRunId={reportRun.id}
                  eventsById={eventsById}
                  onEventClick={scrollToEvent}
                  askPermission="reviews.manage"
                  canAsk={canManageReviews}
                  askDisabledReason={DECISION_TRACING_PERMISSION_REASON}
                />
              )}

              {aiResult ? (
                <>
                  <ExecutiveSummarySection
                    ai={aiResult}
                    onViewAllDecisions={() => decisionsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                  />
                  <div ref={decisionsRef}>
                    <SectionCard
                      id="engineering-decisions"
                      title="Engineering Decisions"
                      sub="Search core engineering decisions across the part's life cycle"
                    >
                      <DecisionLog
                        decisions={aiResult.decision_log ?? []}
                        hasDecisionLog={aiResult.decision_log !== null}
                        milestoneCodes={milestoneCodes}
                        eventsById={eventsById}
                        onEventClick={scrollToEvent}
                      />
                    </SectionCard>
                  </div>
                  <KeyEventsSection ai={aiResult} />
                  <OpenRisksSection ai={aiResult} />
                  <FollowUpsSection ai={aiResult} />
                </>
              ) : (
                <div className="flex items-start gap-3 rounded-2xl border border-kyumi-warning bg-kyumi-warning-bg px-5 py-4 text-sm text-kyumi-warning-text">
                  <KyumiAiIcon className="mt-0.5 h-4 w-4 shrink-0" />
                  <div>
                    <p className="font-semibold">Kyumi AI synthesis not available for this run</p>
                    <p className="mt-1">
                      {aiFailedButPayloadExists
                        ? 'AI generation failed; the deterministic timeline below is still authoritative. Regenerate to retry the synthesis.'
                        : 'Regenerate the report to produce the decision log, key events, risks, and summaries.'}
                    </p>
                  </div>
                </div>
              )}

              <ChronoTimeline ref={chronoRef} events={payload.events} />

              <p className="pb-4 text-center text-[11px] text-muted-foreground">
                Deterministic timeline data is authoritative · Kyumi AI sections are derived synthesis · payload {payload.payloadVersion ?? 'unknown'}
              </p>
            </>
          )}
        </div>
      </div>
    </>
  )
}
