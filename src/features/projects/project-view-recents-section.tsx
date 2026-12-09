import { useState } from 'react'

import { KyumiIcon } from '@/design-system'
import {
  KyumiMenu,
  KyumiMenuContent,
  KyumiMenuItem,
  KyumiMenuTrigger,
} from '@/components/ui/kyumi-overlays'

import { useProjectPersonalRecents } from './project-personal-state-store'
import type { ProjectViewRecentsIdentity } from './project-view-recents'

export interface ProjectViewRecentsSectionProps {
  identity: ProjectViewRecentsIdentity
  accessContext?: string
  onOpenProject: (projectId: string) => void
}

export function ProjectViewRecentsSection({
  identity,
  accessContext,
  onOpenProject,
}: ProjectViewRecentsSectionProps) {
  const [expanded, setExpanded] = useState(true)
  const { recents, controller } = useProjectPersonalRecents(identity, accessContext)

  if (!controller || recents.length === 0) return null

  return (
    <div className="k-app-recents" data-testid="project-recents">
      <div className="k-row k-app-nav-row k-app-recents-head">
        <button
          aria-expanded={expanded}
          className="k-app-recents-toggle"
          onClick={() => setExpanded((value) => !value)}
          type="button"
        >
          <span className={`k-app-recents-disclosure${expanded ? ' is-open' : ''}`}>
            <KyumiIcon name="chevron" />
          </span>
          <span className="k-app-nav-label">Recents</span>
        </button>
        <span className="k-app-row-actions">
          <KyumiMenu>
            <KyumiMenuTrigger
              aria-label="Recents options"
              className="k-button k-button--ghost k-icon-button k-app-recents-menu-trigger"
              title="Recents options"
            >
              <KyumiIcon name="more" />
            </KyumiMenuTrigger>
            <KyumiMenuContent
              align="start"
              aria-label="Recents options"
              className="k-app-recents-menu k-app-recents-menu--head"
              side="right"
              sideOffset={27}
            >
              <KyumiMenuItem onClick={() => { void controller.clear() }}>
                <KyumiIcon name="folder" />
                Clear recents
              </KyumiMenuItem>
            </KyumiMenuContent>
          </KyumiMenu>
        </span>
      </div>

      {expanded ? recents.map((recent) => (
        <div className="k-row k-app-nav-row k-app-recent-row" key={recent.id}>
          <button
            className="k-app-recent-open"
            onClick={() => {
              void controller.visit(recent.id)
              onOpenProject(recent.id)
            }}
            title={recent.name}
            type="button"
          >
            <span className="k-app-recent-name">{recent.name}</span>
          </button>
          <span className="k-app-row-actions">
            <KyumiMenu>
              <KyumiMenuTrigger
                aria-label={`Options for recent project ${recent.name}`}
                className="k-button k-button--ghost k-icon-button k-app-recents-menu-trigger"
                title={`Options for ${recent.name}`}
              >
                <KyumiIcon name="more" />
              </KyumiMenuTrigger>
              <KyumiMenuContent
                align="start"
                aria-label={`Options for ${recent.name}`}
                className="k-app-recents-menu k-app-recents-menu--row"
                side="right"
                sideOffset={27}
              >
                <KyumiMenuItem
                  onClick={() => { void controller.remove(recent.id) }}
                >
                  <KyumiIcon name="folder" />
                  Remove from recents
                </KyumiMenuItem>
              </KyumiMenuContent>
            </KyumiMenu>
          </span>
        </div>
      )) : null}
    </div>
  )
}
