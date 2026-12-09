// Public API of the usage-analytics feature (OpenSpec changes add-product-analytics and
// refine-product-analytics): the browser's page views, the tab's organization, active time by
// surface and page, and file opens. The SDK wrapper itself is `@/lib/analytics`. See
// docs/architecture/workspace-feature-slices.md.
export { startActiveTimeTracking } from './active-time-tracking'
export { useAnalyticsOrganization } from './use-analytics-organization'
export { useAnalyticsSurface, type OpenedFile } from './use-analytics-surface'
export { usePageviews } from './use-pageviews'
export { workspaceSurface, type WorkspaceLocationKind } from './lib/workspace-surface'
