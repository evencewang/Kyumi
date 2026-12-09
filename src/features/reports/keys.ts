export const dfmReportKeys = {
  latestProjectTimeline: (projectId: string | null | undefined, succeededOnly: boolean) => [
    'dfm-reports',
    'project-timeline',
    'latest',
    projectId ?? null,
    succeededOnly ? 'succeeded' : 'any',
  ] as const,
  // Prefix shared by every `run` key, so the reconcile paths — which do not
  // know which run moved — can sweep all mounted run details in one call.
  runs: ['dfm-reports', 'run'] as const,
  run: (reportRunId: string | null | undefined) => [
    'dfm-reports',
    'run',
    reportRunId ?? null,
  ] as const,
}
