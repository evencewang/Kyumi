import { Settings as SettingsIcon } from 'lucide-react'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom'

import { OPEN_COMMAND_PALETTE_EVENT } from '@/components/CommandPalette'
import { AppAccountMenu } from '@/components/layout/AppAccountMenu'
import { DialogClose } from '@/components/ui/dialog'
import { KyumiIconButton } from '@/components/ui/kyumi-actions'
import {
  KyumiDialog,
  KyumiDialogContent,
  KyumiDialogTrigger,
} from '@/components/ui/kyumi-overlays'
import { KyumiIcon, type KyumiGlyphName } from '@/design-system'
import { useInboxCount } from '@/features/inbox'
import { useOrganization } from '@/features/org-context'
import {
  ProjectViewRecentsSection,
  visitProjectPersonalRecent,
  type ProjectViewRecentsIdentity,
} from '@/features/projects'
import { useQueueCount } from '@/features/queue'
import { useAuth } from '@/hooks/use-auth'
import { cn } from '@/lib/utils'

import './app-shell.css'

const HUB_DESTINATIONS: ReadonlyArray<{
  glyph?: KyumiGlyphName
  /** The row carries the Inbox's unread count (activity-inbox D8). */
  inbox?: boolean
  label: string
  settingsIcon?: boolean
  to: string
}> = [
  { glyph: 'drawing', label: 'Controlled Documents', to: '/documents' },
  { glyph: 'change-request', inbox: true, label: 'Activity', to: '/activity' },
  { label: 'Settings', settingsIcon: true, to: '/settings' },
]

const HUB_DEFERRED = [
  { glyph: 'connector', label: 'Connectors' },
  { glyph: 'help', label: 'Help' },
] as const satisfies ReadonlyArray<{ glyph: KyumiGlyphName; label: string }>

function isHubDestination(pathname: string): boolean {
  return HUB_DESTINATIONS.some(({ to }) => pathname === to || pathname.startsWith(`${to}/`))
}

function titleForPath(pathname: string): string {
  if (pathname.startsWith('/quick-reviews')) return 'Quick Review'
  if (pathname.startsWith('/queue')) return 'Queue'
  if (pathname.startsWith('/settings')) return 'Settings'
  if (pathname.startsWith('/api-sessions')) return 'API access'
  if (pathname.endsWith('/documents') || pathname.startsWith('/documents')) return 'Controlled Documents'
  if (pathname.endsWith('/activity') || pathname.startsWith('/activity')) return 'Activity'
  if (pathname.startsWith('/project/')) return 'Project'
  return 'Projects'
}

/**
 * The count a rail badge shows. It is hidden at zero, and while no count has
 * been proven at all: on first load and on a first failure (R97, R242). A
 * count that was proven stays while a background read is out or has just
 * failed, so the rail and the page never say two different things
 * (smoothness 11).
 */
function provenBadge(count: number | undefined): number | null {
  return count !== undefined && count > 0 ? count : null
}

/** A row's accessible name, carrying its badge when it shows one. */
function badgedLabel(label: string, badge: number | null): string {
  return badge === null ? label : `${label} ${badge}`
}

function NavCount({ badge }: { badge: number | null }) {
  return badge === null ? null : <span className="k-app-nav-count">{badge}</span>
}

function QueueNavRow({ collapsed, onNavigate }: { collapsed: boolean; onNavigate?: () => void }) {
  const badge = provenBadge(useQueueCount().data)
  const label = badgedLabel('Queue', badge)
  return (
    <NavLink
      aria-label={label}
      className="k-row k-app-nav-row k-app-nav-link"
      onClick={onNavigate}
      title={collapsed ? label : undefined}
      to="/queue"
    >
      <KyumiIcon name="queue" />
      <span className="k-app-nav-label">Queue</span>
      <NavCount badge={badge} />
    </NavLink>
  )
}

function RoadmapPlaceholder({ glyph, label, hubChild = true }: { glyph: KyumiGlyphName; label: string; hubChild?: boolean }) {
  return (
    <button
      aria-label={`${label} · Coming later`}
      className={cn('k-row k-app-nav-row k-app-roadmap-row', hubChild && 'k-app-hub-child')}
      data-roadmap-placeholder="true"
      disabled
      title={`${label} · Coming later`}
      type="button"
    >
      <KyumiIcon name={glyph} />
      <span className="k-app-nav-label">{label}</span>
      <span className="k-app-roadmap-copy">Coming later</span>
    </button>
  )
}

function RailKyumiMark() {
  return (
    <svg aria-hidden="true" className="k-app-assistant-mark" fill="none" viewBox="0 0 24 24">
      <path d="M12 7.8V5.2" stroke="var(--k-text-primary)" strokeWidth="1.5" />
      <circle cx="12" cy="3.1" fill="var(--k-ai-mark-amber)" r="2.1" stroke="var(--k-text-primary)" strokeWidth="1.4" />
      <rect fill="var(--k-bg-raised)" height="14" rx="5" stroke="var(--k-text-primary)" strokeWidth="1.7" width="16.8" x="3.6" y="7.8" />
      <rect fill="var(--k-teal-bright)" height="5.4" rx="2.7" stroke="var(--k-text-primary)" strokeWidth="1.4" width="10" x="7" y="12.9" />
      <circle cx="10.2" cy="15.6" fill="var(--k-text-primary)" r="1.15" />
      <circle cx="13.8" cy="15.6" fill="var(--k-text-primary)" r="1.15" />
    </svg>
  )
}

function RailKyumiTile() {
  const [pressed, setPressed] = useState(false)
  const [wiggleToken, setWiggleToken] = useState(0)

  const startPress = () => {
    if (pressed) return
    setPressed(true)
    setWiggleToken((token) => token + 1)
  }

  return (
    <button
      aria-label="Kyumi AI, coming later"
      className="k-row k-app-nav-row k-app-assistant"
      data-kyumi-assistant="true"
      data-pressed={pressed}
      onBlur={() => setPressed(false)}
      onKeyDown={(event) => {
        if ((event.key === ' ' || event.key === 'Enter') && !event.repeat) startPress()
      }}
      onKeyUp={(event) => {
        if (event.key === ' ' || event.key === 'Enter') setPressed(false)
      }}
      onPointerCancel={() => setPressed(false)}
      onPointerDown={(event) => {
        if (event.button === 0) startPress()
      }}
      onPointerLeave={() => setPressed(false)}
      onPointerUp={() => setPressed(false)}
      type="button"
    >
      <span className="k-app-assistant-mark-wrap" data-wiggle={wiggleToken > 0} key={wiggleToken}>
        <RailKyumiMark />
      </span>
      <span className="k-app-nav-label">Kyumi</span>
      <span aria-hidden="true" className="k-app-assistant-slot">
        <span className="k-app-assistant-beta"><span className="k-app-assistant-beta-copy">beta</span></span>
        <KyumiIcon className="k-app-assistant-plus" name="plus" />
      </span>
    </button>
  )
}

function RailContents({
  collapsed,
  mobile = false,
  onCollapse,
  onExpand,
  onNavigate,
  onOpenRecentProject,
  quickReviewEnabled,
  recentsIdentity,
  recentsAccessContext,
  canInvite,
}: {
  collapsed: boolean
  mobile?: boolean
  onCollapse?: () => void
  onExpand?: () => void
  onNavigate?: () => void
  onOpenRecentProject: (projectId: string) => void
  quickReviewEnabled?: boolean
  recentsIdentity: ProjectViewRecentsIdentity
  recentsAccessContext: string
  canInvite: boolean
}) {
  const { pathname, key: locationKey } = useLocation()
  const hubChildrenId = useId()
  const [hubChoice, setHubChoice] = useState<{ locationKey: string; open: boolean } | null>(null)
  const hubOpen = hubChoice?.locationKey === locationKey ? hubChoice.open : isHubDestination(pathname)
  const showHubChildren = hubOpen && !collapsed
  // The Inbox's unread count rides on Activity, and on the Hub header while
  // the group is closed (or the rail collapsed), so it is still seen.
  const inboxBadge = provenBadge(useInboxCount().data)
  const hubBadge = showHubChildren ? null : inboxBadge
  const hubLabel = badgedLabel('Hub', hubBadge)

  const toggleHub = () => {
    if (collapsed) {
      onExpand?.()
      setHubChoice({ locationKey, open: true })
      return
    }
    setHubChoice({ locationKey, open: !hubOpen })
  }

  return (
    <>
      <div className="k-app-rail-header">
        <AppAccountMenu appearance="rail" collapsed={collapsed} />
        {!mobile && (
          <KyumiIconButton
            className="k-app-collapse-control"
            label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            onClick={onCollapse}
          >
            <KyumiIcon className={cn(collapsed && 'k-app-expand-glyph')} name="collapse" />
          </KyumiIconButton>
        )}
        {mobile && (
          <DialogClose
            render={
              <KyumiIconButton className="k-app-mobile-close" label="Close navigation">
                <KyumiIcon name="close" />
              </KyumiIconButton>
            }
          />
        )}
      </div>

      <nav aria-label="Primary navigation" className="k-app-nav">
        <div className="k-app-nav-group">
          <QueueNavRow collapsed={collapsed} onNavigate={onNavigate} />
          <div className="k-app-nav-destination">
            <NavLink
              aria-label="Projects"
              className="k-row k-app-nav-row k-app-nav-link"
              onClick={onNavigate}
              title={collapsed ? 'Projects' : undefined}
              to="/projects"
            >
              <KyumiIcon name="folder" />
              <span className="k-app-nav-label">Projects</span>
            </NavLink>
            <ProjectViewRecentsSection
              accessContext={recentsAccessContext}
              identity={recentsIdentity}
              key={`${recentsIdentity.userId ?? ''}:${recentsIdentity.organizationId ?? ''}`}
              onOpenProject={(projectId) => {
                onNavigate?.()
                onOpenRecentProject(projectId)
              }}
            />
          </div>
          {/* Greyed out and inaccessible while the CAD viewer port is tested:
              Quick Review returns in the clean-up rounds (25 R3, card 4.7). */}
          {quickReviewEnabled && (
            <RoadmapPlaceholder glyph="lightning" hubChild={false} label="Quick Review" />
          )}
        </div>

        <div className="k-app-nav-group k-app-nav-group--hub">
          <button
            aria-controls={hubChildrenId}
            aria-expanded={showHubChildren}
            aria-label={hubLabel}
            className="k-row k-app-nav-row k-app-hub-toggle"
            onClick={toggleHub}
            title={collapsed ? hubLabel : undefined}
            type="button"
          >
            <span className={cn('k-app-hub-disclosure', showHubChildren && 'is-open')}>
              <KyumiIcon name="chevron" />
            </span>
            <span className="k-app-nav-label">Hub</span>
            <NavCount badge={hubBadge} />
          </button>
          <div className="k-app-hub-children" hidden={!showHubChildren} id={hubChildrenId}>
            {showHubChildren && (
              <>
                {HUB_DESTINATIONS.map((destination) => {
                  const badge = destination.inbox ? inboxBadge : null
                  return (
                    <NavLink
                      aria-label={badgedLabel(destination.label, badge)}
                      className="k-row k-app-nav-row k-app-nav-link k-app-hub-child"
                      key={destination.to}
                      onClick={onNavigate}
                      to={destination.to}
                    >
                      {destination.settingsIcon ? (
                        <SettingsIcon aria-hidden="true" className="k-icon" />
                      ) : (
                        <KyumiIcon name={destination.glyph!} />
                      )}
                      <span className="k-app-nav-label">{destination.label}</span>
                      <NavCount badge={badge} />
                    </NavLink>
                  )
                })}
                <RoadmapPlaceholder glyph="import" label="Import data" />
                {canInvite ? (
                  <Link
                    aria-label="Invite people"
                    className="k-row k-app-nav-row k-app-nav-link k-app-hub-child"
                    onClick={onNavigate}
                    to="/settings?tab=members&invite=1"
                  >
                    <KyumiIcon name="invite" />
                    <span className="k-app-nav-label">Invite people</span>
                  </Link>
                ) : (
                  <button
                    aria-label="Invite people"
                    className="k-row k-app-nav-row k-app-roadmap-row k-app-hub-child"
                    disabled
                    type="button"
                  >
                    <KyumiIcon name="invite" />
                    <span className="k-app-nav-label">Invite people</span>
                  </button>
                )}
                {HUB_DEFERRED.map((item) => (
                  <RoadmapPlaceholder key={item.label} {...item} />
                ))}
              </>
            )}
          </div>
        </div>
      </nav>

      <RailKyumiTile />
    </>
  )
}

export interface AppShellProps {
  children: ReactNode
  /** The floating command-palette button; the project workspace draws none (spec workspace-chrome). */
  commandPalette?: boolean
  contentOwnsTopbar?: boolean
  quickReviewEnabled?: boolean
  /** The workspace supplies this only after its project read confirms access. */
  recentProjectId?: string
}

export function AppShell({
  children,
  commandPalette = true,
  contentOwnsTopbar: contentOwnsTopbarOverride,
  quickReviewEnabled = false,
  recentProjectId,
}: AppShellProps) {
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const { user } = useAuth()
  const organization = useOrganization()
  const recentUserId = user?.id
  const recentOrganizationId = organization.activeOrganization?.id
  const recordedVisit = useRef<{ scope: string; projectId?: string }>({ scope: '' })
  useEffect(() => {
    const scope = JSON.stringify([pathname, recentUserId, recentOrganizationId])
    if (recordedVisit.current.scope !== scope) recordedVisit.current = { scope }
    if (!recentProjectId || !recentUserId || !recentOrganizationId) return
    if (recordedVisit.current.projectId === recentProjectId) return
    recordedVisit.current.projectId = recentProjectId
    // A share link or bookmarked URL bypasses the Projects page. The server
    // validates access and supplies the permitted name before the rail shows it.
    // A later authorization refresh must not undo Clear recents on this visit.
    visitProjectPersonalRecent({
      userId: recentUserId,
      organizationId: recentOrganizationId,
    }, recentProjectId)
  }, [pathname, recentProjectId, recentUserId, recentOrganizationId])
  const contentOwnsTopbar = contentOwnsTopbarOverride ?? (
    pathname === '/projects' || pathname === '/projects/new'
  )
  const showCommandPalette = commandPalette && !contentOwnsTopbar
  const recentsIdentity = {
    userId: user?.id,
    organizationId: organization.activeOrganization?.id,
  }
  const recentsAccessContext = [
    organization.state ?? 'unknown',
    organization.activeOrganization?.id ?? 'project-access',
    ...(organization.activeOrganization?.permissions ?? []).slice().sort(),
  ].join('\u001f')
  const canInvite = organization.activeOrganization?.permissions.includes('org.members.invite') ?? false
  const [collapsed, setCollapsed] = useState(false)
  const [mobileOpen, setMobileOpen] = useState(false)

  const openCommandPalette = () => {
    window.dispatchEvent(new Event(OPEN_COMMAND_PALETTE_EVENT))
  }

  return (
    <div className="k-app-shell" data-testid="app-shell">
      <aside
        aria-label="Application sidebar"
        className="k-app-rail k-app-rail--desktop"
        data-collapsed={collapsed}
        data-testid="app-rail"
      >
        <RailContents
          collapsed={collapsed}
          recentsIdentity={recentsIdentity}
          recentsAccessContext={recentsAccessContext}
          canInvite={canInvite}
          quickReviewEnabled={quickReviewEnabled}
          onCollapse={() => setCollapsed((value) => !value)}
          onExpand={() => setCollapsed(false)}
          onOpenRecentProject={(projectId) => navigate(`/project/${projectId}`)}
        />
      </aside>

      <KyumiDialog onOpenChange={setMobileOpen} open={mobileOpen}>
        <div className="k-app-main">
          <section
            className="k-app-surface"
            data-content-topbar={contentOwnsTopbar}
            data-testid="app-surface"
          >
            <header className="k-app-topbar" data-testid="app-topbar">
              <KyumiDialogTrigger
                render={
                  <KyumiIconButton className="k-app-mobile-trigger" label="Open navigation">
                    <KyumiIcon name="queue" />
                  </KyumiIconButton>
                }
              />
              <span className="k-app-topbar-title">{titleForPath(pathname)}</span>
              {showCommandPalette ? (
                <KyumiIconButton
                  className="k-app-search-control"
                  label="Open command palette"
                  onClick={openCommandPalette}
                >
                  <KyumiIcon name="search" />
                </KyumiIconButton>
              ) : null}
            </header>
            <main className="k-app-content">{children}</main>
          </section>
        </div>

        <KyumiDialogContent
          aria-label="Application navigation"
          className="k-app-rail k-app-rail--mobile"
          data-collapsed="false"
          data-testid="app-mobile-rail"
          overlayClassName="k-app-mobile-backdrop"
          showCloseButton={false}
        >
          <RailContents
            collapsed={false}
            recentsIdentity={recentsIdentity}
            recentsAccessContext={recentsAccessContext}
            canInvite={canInvite}
            quickReviewEnabled={quickReviewEnabled}
            mobile
            onNavigate={() => setMobileOpen(false)}
            onOpenRecentProject={(projectId) => navigate(`/project/${projectId}`)}
          />
        </KyumiDialogContent>
      </KyumiDialog>
    </div>
  )
}
