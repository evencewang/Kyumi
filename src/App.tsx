import { Suspense, lazy } from 'react'
import { BrowserRouter, Navigate, Outlet, Routes, Route, useMatch, useParams } from 'react-router-dom'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Toaster } from '@/components/ui/sonner'
import { CommandPalette } from '@/components/CommandPalette'
import { ConfirmProvider } from '@/components/ConfirmProvider'
import { RouteGuard } from '@/components/RouteGuard'
import { DefaultRedirect } from '@/components/DefaultRedirect'
import { ProjectPermissionProvider } from '@/features/_shared'
import { useOrganization } from '@/features/org-context'
import { useAnalyticsOrganization, usePageviews } from '@/features/usage-analytics'
import { AppearanceProvider } from '@/features/appearance'

// Layouts
import { AuthenticatedAppShell } from '@/components/layout/AuthenticatedAppShell'

// Demo deck pages (new)
import { ProjectsTable } from '@/pages/ProjectsTable'
import { Queue } from '@/pages/Queue'
import { Workspace } from '@/pages/Workspace'
import { MilestoneDetails } from '@/pages/MilestoneDetails'
import { FaiReportDetailPage } from '@/pages/FaiReportDetailPage'
import { ActivityLog } from '@/pages/ActivityLog'
import { DocumentVault } from '@/pages/DocumentVault'
import { SettingsPage } from '@/pages/SettingsPage'
import { ApiSessionApprovePage } from '@/pages/ApiSessionApprovePage'
import { OrgInviteLanding } from '@/pages/OrgInviteLanding'
import { EmailUnsubscribePage } from '@/pages/EmailUnsubscribePage'
import { OrganizationSetup } from '@/pages/OrganizationSetup'
import { ReviewWorkspace } from '@/pages/ReviewWorkspace'
import { Activity } from '@/pages/Activity'
import { DecisionTracingPage } from '@/pages/DecisionTracingPage'
import { SharedSnapshotPage } from '@/pages/SharedSnapshotPage'

// Signed-out and account pages
import { Login } from '@/pages/Login'
import { SignUp } from '@/pages/SignUp'
import { AuthConfirm } from '@/pages/AuthConfirm'
import { AccountSetup } from '@/pages/AccountSetup'
import { ResetPassword } from '@/pages/ResetPassword'

// App-level hooks
import { useAuth } from '@/hooks/use-auth'
import { useProject } from '@/hooks/use-projects'
import { useProcessingJobsRealtime } from '@/hooks/use-processing-realtime'
import { useRebuildFreshness } from '@/hooks/use-rebuild-freshness'
import { useUnsavedChangesGuard } from '@/hooks/use-unsaved-changes-guard'
import {
  useHasAnyDfmComposerDraft,
  useHasAnyDfmReplyDraft,
  useHasPendingDfmPinDraft,
} from '@/features/dfm'
import { useHasAnyMarkupDraft } from '@/features/markup'
import { useViewerIssueDraftIdentityLifetime } from '@/app/draft-lifetime'
import { useAppFullScreenShortcut } from '@/lib/app-full-screen'

// The lab test page (card 4.8a; 23.1C, 25 R2A): development builds only, no sign-in. A production build folds
// `import.meta.env.DEV` to false, which drops the route and the page's chunk. Leaf-imported for that code split.
const LabTestPage = import.meta.env.DEV
  ? lazy(() => import('@/features/lab-test/LabTestPage').then((module) => ({ default: module.LabTestPage })))
  : null

function AppGlobalHooks() {
  const { activeOrganizationId, activeOrganization, membershipsSettled } = useOrganization()
  const { user, isLoading: authLoading } = useAuth()
  // Product analytics (add-product-analytics D5, D8; refine-product-analytics D2): this tab's
  // organization first, so a page view in the same render already carries it; page views once the
  // session and the memberships are read, so a load's first page view carries the organization.
  useAnalyticsOrganization(activeOrganizationId, activeOrganization?.name)
  usePageviews(!authLoading && membershipsSettled)
  const shownProjectId = useMatch('/project/:projectId/*')?.params.projectId
  useViewerIssueDraftIdentityLifetime(user?.id, activeOrganizationId)
  useProcessingJobsRealtime(Boolean(activeOrganizationId))
  // One subscription for the Rebuild's events (R157): the shown project's tree,
  // side card and windows, and the Queue count on every page.
  useRebuildFreshness({ projectId: shownProjectId, userId: user?.id })
  // Card 03a (KYU-230): Cmd+Shift+F or Ctrl+Shift+F toggles the browser's full screen of the whole app, on every page.
  useAppFullScreenShortcut()
  const hasUnsavedComment = useHasAnyDfmComposerDraft()
  const hasUnsavedReply = useHasAnyDfmReplyDraft()
  const hasUnsavedMarkup = useHasAnyMarkupDraft()
  const hasPendingPinDraft = useHasPendingDfmPinDraft()
  // Module-owned work survives in-app unmounts but not a tab close. Inventory
  // every draft owner here, including staged attachment File objects.
  useUnsavedChangesGuard(
    hasUnsavedComment
      || hasUnsavedReply
      || hasUnsavedMarkup
      || hasPendingPinDraft,
  )
  return null
}

function ProjectPermissionBoundary() {
  const { projectId } = useParams()
  const project = useProject(projectId)
  return (
    <ProjectPermissionProvider projectId={projectId} permissions={project.error ? undefined : project.data?.current_user_permissions} isLoading={project.isPending}>
      <Outlet />
    </ProjectPermissionProvider>
  )
}

export default function App() {
  return (
    <AppearanceProvider>
    <TooltipProvider delay={0}>
      <ConfirmProvider>
      <BrowserRouter>
        <AppGlobalHooks />
        <Routes>
          {/* Auth routes (no shell) */}
          <Route path="/login" element={<Login />} />
          <Route path="/signup" element={<SignUp />} />
          {/* Every emailed link lands here, then setup, reset or `next`. */}
          <Route path="/auth/confirm" element={<AuthConfirm />} />
          <Route path="/account/setup" element={<AccountSetup />} />
          <Route path="/reset-password" element={<ResetPassword />} />
          <Route path="/shared" element={<SharedSnapshotPage />} />
          {LabTestPage ? (
            <Route path="/lab-test" element={<Suspense fallback={null}><LabTestPage /></Suspense>} />
          ) : null}
          {/* The organisation step (R299): outside the app shell, like sign in. */}
          <Route path="/organization/new" element={<RouteGuard organizationStep><OrganizationSetup /></RouteGuard>} />


          {/* Authenticated app routes */}
          <Route element={<AuthenticatedAppShell />}>
            <Route path="/projects" element={<RouteGuard><ProjectsTable /></RouteGuard>} />
            <Route path="/queue" element={<RouteGuard><Queue /></RouteGuard>} />
            {/* Quick Review is inaccessible while the CAD viewer port is tested; it
                returns in the clean-up rounds (25 R3, card 4.7). */}
            <Route path="/quick-reviews" element={<Navigate to="/" replace />} />
            <Route path="/quick-reviews/:itemId" element={<Navigate to="/" replace />} />
            <Route path="/projects/new" element={<RouteGuard><ProjectsTable initialCreation="project" /></RouteGuard>} />
            <Route path="/projects/new/upload" element={<Navigate to="/projects/new" replace />} />
            <Route path="/projects/new/setup" element={<Navigate to="/projects/new" replace />} />
            <Route path="/documents" element={<RouteGuard><DocumentVault /></RouteGuard>} />
            <Route path="/activity" element={<RouteGuard><Activity /></RouteGuard>} />
            <Route path="/settings" element={<RouteGuard><SettingsPage /></RouteGuard>} />
            <Route path="/api-sessions/approve" element={<RouteGuard><ApiSessionApprovePage /></RouteGuard>} />
          </Route>

          {/* Project routes share one permission context, seeded from the existing project permission RPC. */}
          <Route path="/project/:projectId" element={<RouteGuard shell><ProjectPermissionBoundary /></RouteGuard>}>
            {/* Project workspace (full-screen, own nav - accessible to both via project membership) */}
            <Route index element={<Workspace />} />

            {/* Project sub-pages (with top nav - accessible to both via project membership) */}
            <Route element={<AuthenticatedAppShell />}>
              <Route path="milestone/:milestone" element={<MilestoneDetails />} />
              <Route path="fai/:reportId" element={<FaiReportDetailPage />} />
              <Route path="report" element={<DecisionTracingPage />} />
              <Route path="activity" element={<ActivityLog />} />
              <Route path="documents" element={<DocumentVault />} />
            </Route>
          </Route>

          {/* The invite page (R299, R303): outside the guard and the shells, like sign in. */}
          <Route path="/org/invite/:token" element={<OrgInviteLanding />} />
          {/* An email's unsubscribe link: signed out is fine, like the invite page. */}
          <Route path="/email/unsubscribe" element={<EmailUnsubscribePage />} />

          {/* Review routes */}
          <Route path="/reviews/:reviewId" element={<RouteGuard shell><ReviewWorkspace /></RouteGuard>} />

          {/* Default redirect */}
          <Route path="/" element={<DefaultRedirect />} />
          <Route path="/dashboard" element={<DefaultRedirect />} />
          <Route path="*" element={<DefaultRedirect />} />
        </Routes>
        <CommandPalette />
      </BrowserRouter>
      <Toaster />
      </ConfirmProvider>
    </TooltipProvider>
    </AppearanceProvider>
  )
}
