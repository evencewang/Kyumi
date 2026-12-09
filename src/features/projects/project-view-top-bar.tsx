import { KyumiIcon } from '@/design-system'

import type { ProjectCatalogTab } from './use-project-catalog-tool'

export interface ProjectViewTopBarProps {
  activeTab: ProjectCatalogTab
  canCreate: boolean
  displayOptionsOpen?: boolean
  filterCount: number
  filterOpen?: boolean
  onChangeTab: (tab: ProjectCatalogTab) => void
  onCloseSearch: () => void
  onCreateProject: () => void
  onOpenDisplayOptions?: () => void
  onOpenFilter?: () => void
  onOpenScope?: () => void
  onOpenSearch: () => void
  onSearchChange: (value: string) => void
  onSearchEscape: () => boolean
  resultCount: number
  scopeLabel: string
  searchOpen: boolean
  searchValue: string
}

function DisplayOptionsIcon() {
  return (
    <svg aria-hidden="true" className="k-icon" fill="currentColor" viewBox="0 0 16 16">
      <path
        d="M3.2 3.4h9.6M3.2 8h9.6M3.2 12.6h9.6"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.7"
      />
      <circle cx="10.4" cy="3.4" r="2" />
      <circle cx="5.6" cy="8" r="2" />
      <circle cx="9.2" cy="12.6" r="2" />
    </svg>
  )
}

export function ProjectViewTopBar({
  activeTab,
  canCreate,
  displayOptionsOpen = false,
  filterCount,
  filterOpen = false,
  onChangeTab,
  onCloseSearch,
  onCreateProject,
  onOpenDisplayOptions,
  onOpenFilter,
  onOpenScope,
  onOpenSearch,
  onSearchChange,
  onSearchEscape,
  resultCount,
  scopeLabel,
  searchOpen,
  searchValue,
}: ProjectViewTopBarProps) {
  const resultLabel = `${resultCount} ${resultCount === 1 ? 'result' : 'results'}`

  return (
    <header className="k-project-view-topbar" data-testid="project-view-topbar">
      <button
        aria-disabled={!onOpenScope}
        aria-haspopup="menu"
        className="k-button k-button--ghost k-project-view-scope"
        onClick={onOpenScope}
        type="button"
      >
        {scopeLabel}
        <span className="k-project-view-chevron-slot">
          <KyumiIcon className="k-project-view-chevron" name="chevron" />
        </span>
      </button>

      <div aria-label="Catalog view" className="k-project-view-segmented" role="tablist">
        {(['projects', 'parts'] as const).map((tab) => (
          <button
            aria-selected={activeTab === tab}
            className="k-project-view-tab"
            key={tab}
            onClick={() => onChangeTab(tab)}
            role="tab"
            type="button"
          >
            {tab === 'projects' ? 'Projects' : 'Parts'}
          </button>
        ))}
      </div>

      {searchOpen ? (
        <div className="k-project-view-search-field" role="search">
          <KyumiIcon name="search" />
          <input
            aria-label="Search projects, parts and files"
            autoFocus
            onChange={(event) => onSearchChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Escape') return
              if (!onSearchEscape()) return
              event.preventDefault()
              event.stopPropagation()
            }}
            placeholder="Search projects, parts and files"
            type="search"
            value={searchValue}
          />
          {searchValue ? <span className="k-project-view-result-count">{resultLabel}</span> : null}
          <button
            aria-label="Close search"
            className="k-button k-button--ghost k-icon-button k-project-view-frame-button"
            onClick={onCloseSearch}
            type="button"
          >
            <KyumiIcon name="close" />
          </button>
        </div>
      ) : (
        <div className="k-project-view-tools">
          <button
            aria-label="Search"
            className="k-button k-button--ghost k-icon-button k-project-view-frame-button"
            data-project-view-trigger="search"
            onClick={onOpenSearch}
            type="button"
          >
            <KyumiIcon name="search" />
          </button>
          <span className="k-project-view-filter-control">
            <button
              aria-disabled={!onOpenFilter}
              aria-expanded={filterOpen}
              aria-haspopup="menu"
              aria-label="Filter"
              className={`k-button k-button--ghost k-icon-button k-project-view-frame-button${filterCount || filterOpen ? ' is-selected' : ''}`}
              data-project-view-trigger="filter"
              onClick={onOpenFilter}
              type="button"
            >
              <KyumiIcon name="filter" />
            </button>
            {filterCount ? <span className="k-project-view-filter-count">{filterCount}</span> : null}
          </span>
          <button
            aria-disabled={!onOpenDisplayOptions}
            aria-expanded={displayOptionsOpen}
            aria-haspopup="menu"
            aria-label="Display options"
            className={`k-button k-button--ghost k-icon-button k-project-view-frame-button${displayOptionsOpen ? ' is-selected' : ''}`}
            data-project-view-trigger="adjust"
            onClick={onOpenDisplayOptions}
            type="button"
          >
            <DisplayOptionsIcon />
          </button>
          {canCreate ? (
            <>
              <span aria-hidden="true" className="k-project-view-divider" />
              <button
                className="k-button k-button--ghost k-project-view-frame-button"
                onClick={onCreateProject}
                type="button"
              >
                <KyumiIcon name="plus" />
                New project
              </button>
            </>
          ) : null}
        </div>
      )}
    </header>
  )
}
