import {
  getLatestProjectTimelineReport,
  getReportRun,
  type ReportRun,
} from '@/lib/report-api'

export async function readReportRun(
  reportRunId: string,
  accessToken: string,
  signal?: AbortSignal,
): Promise<ReportRun> {
  return getReportRun(reportRunId, accessToken, signal)
}

export async function readLatestProjectTimelineReport(
  projectId: string,
  accessToken: string,
  options: { succeededOnly: boolean; signal?: AbortSignal },
): Promise<ReportRun | null> {
  return getLatestProjectTimelineReport(projectId, accessToken, options)
}
