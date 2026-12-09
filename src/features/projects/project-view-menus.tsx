import { KyumiIcon } from '@/design-system'

import {
  formatProjectViewRelativeTime,
  projectViewGroupLabel,
  type ProjectViewPart,
  type ProjectViewPartColumn,
  type ProjectViewProject,
  type ProjectViewProjectColumn,
} from './project-view-model'
import { ProjectViewPartGlyph, ProjectViewProjectGlyph } from './project-view-row'
import type { ProjectCatalogTool } from './use-project-catalog-tool'
import { EMPTY_DISPLAY } from '@/lib/ui-copy'

function Check({ checked }: { checked: boolean }) {
  return (
    <span className="k-project-view-menu-hit" aria-hidden="true">
      <span className={`k-project-view-menu-check${checked ? ' s-checked' : ''}`}>{checked ? '✓' : null}</span>
    </span>
  )
}

function Radio({ checked }: { checked: boolean }) {
  return (
    <span className="k-project-view-menu-hit" aria-hidden="true">
      <span className={`k-project-view-menu-radio${checked ? ' s-checked' : ''}`} />
    </span>
  )
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return <div className="k-project-view-menu-label">{children}</div>
}

function Separator() {
  return <div className="k-project-view-overlay-separator" role="separator" />
}

function Count({ children }: { children: React.ReactNode }) {
  return <span className="k-project-view-menu-count">{children}</span>
}

function MenuRow({
  children,
  checked,
  kind = 'item',
  onClick,
  quiet = false,
}: {
  children: React.ReactNode
  checked?: boolean
  kind?: 'item' | 'checkbox' | 'radio'
  onClick: () => void
  quiet?: boolean
}) {
  const role = kind === 'checkbox' ? 'menuitemcheckbox' : kind === 'radio' ? 'menuitemradio' : 'menuitem'
  return (
    <button
      aria-checked={kind === 'item' ? undefined : checked}
      className={`k-project-view-overlay-row${quiet ? ' is-quiet' : ''}`}
      onClick={onClick}
      role={role}
      type="button"
    >
      {children}
    </button>
  )
}

export function ProjectViewSearchPanel({
  onOpenPart,
  onOpenProject,
  tool,
}: {
  onOpenPart: (part: ProjectViewPart) => void
  onOpenProject: (project: ProjectViewProject) => void
  tool: ProjectCatalogTool
}) {
  const results = tool.searchResults
  if (!tool.q) return null
  const projectRows = results.projects.map((result) => ({
    key: result.key,
    glyph: <ProjectViewProjectGlyph />,
    label: result.project.name,
    title: true,
    meta: `${formatProjectViewRelativeTime(result.project.lastActivityAt ?? result.project.updatedAt)}${tool.projectInCurrentScope(result.project) ? '' : ` · not in ${tool.scopeLabel}`}`,
    open: () => onOpenProject(result.project),
  }))
  const partRows = results.parts.map((result) => ({
    key: result.key,
    glyph: <ProjectViewPartGlyph kind={result.part.kind} />,
    label: `${result.part.name}${result.part.number ? ` · ${result.part.number}` : ''}`,
    title: false,
    meta: `in ${result.part.projectName}${result.part.assemblyPath?.length ? ` › ${result.part.assemblyPath.join(' › ')}` : ''}`,
    open: () => onOpenPart(result.part),
  }))
  const fileRows = results.files.map((result) => ({
    key: result.key,
    glyph: <KyumiIcon name="drawing" />,
    label: result.file.name,
    title: false,
    meta: `in ${result.project.name}${result.part?.assemblyPath?.length ? ` › ${result.part.assemblyPath.join(' › ')}` : ''}${result.part ? ` › ${result.part.name}` : ''}`,
    open: () => result.part ? onOpenPart(result.part) : onOpenProject(result.project),
  }))
  const sections = [
    { key: 'projects', label: 'Projects', count: projectRows.length, rows: projectRows },
    { key: 'parts', label: 'Files and parts', count: partRows.length + fileRows.length, rows: [...partRows, ...fileRows] },
  ]
  if (tool.tab === 'parts') sections.reverse()
  const visibleSections = sections.filter((section) => section.rows.length > 0)

  return (
    <div className="k-project-view-overlay k-project-view-search-panel" data-testid="project-view-search-panel">
      {tool.searchLoading ? <div className="k-project-view-search-empty" role="status">Searching…</div> : null}
      {tool.searchError ? <div className="k-project-view-search-empty" role="alert">Search couldn’t load. Try again.</div> : null}
      {!tool.searchLoading && !tool.searchError && results.totalCount === 0 ? (
        <div className="k-project-view-search-empty">
          <div className="k-project-view-search-empty-title">Nothing matches “{tool.q}”</div>
          <div className="k-project-view-search-empty-reason">Searched names, part numbers and files across all projects.</div>
          <button className="k-button k-button--secondary" onClick={() => tool.submitSearch('')} type="button">Clear</button>
        </div>
      ) : visibleSections.map((section, sectionIndex) => (
        <div key={section.key}>
          {sectionIndex ? <Separator /> : null}
          <div className="k-project-view-search-section">
            <span>{section.label}</span><Count>{section.count}</Count>
          </div>
          {section.rows.map((row) => (
            <button className="k-project-view-search-row" key={row.key} onClick={row.open} type="button">
              <span className="k-project-view-search-glyph">{row.glyph}</span>
              <span className={`k-project-view-search-label${row.title ? ' is-title' : ''}`}>{row.label}</span>
              <span className="k-project-view-search-meta">{row.meta}</span>
            </button>
          ))}
        </div>
      ))}
      {!tool.searchError && results.totalCount > 18 ? (
        <div className="k-project-view-search-section">
          <button aria-label="Previous search page" disabled={tool.searchPage <= 1} onClick={() => tool.setSearchPage(tool.searchPage - 1)} type="button">‹</button>
          <span>{(tool.searchPage - 1) * 18 + 1}–{Math.min(tool.searchPage * 18, results.totalCount)} of {results.totalCount}</span>
          <button aria-label="Next search page" disabled={tool.searchPage * 18 >= results.totalCount} onClick={() => tool.setSearchPage(tool.searchPage + 1)} type="button">›</button>
        </div>
      ) : null}
    </div>
  )
}

export function ProjectViewFilterMenu({ tool }: { tool: ProjectCatalogTool }) {
  const groupLabels = new Map(tool.groups.map((group) => [group.id, projectViewGroupLabel(group, tool.groups)]))
  const updatedRows = (value: typeof tool.projectFilters.updated, set: (value: typeof tool.projectFilters.updated) => void) => (
    <>
      <SectionLabel>Updated</SectionLabel>
      {([['Any time', 'any'], ['Past 7 days', '7d'], ['Past 30 days', '30d']] as const).map(([label, option]) => (
        <MenuRow checked={value === option} key={option} kind="radio" onClick={() => set(option)}>
          <Radio checked={value === option} />{label}
        </MenuRow>
      ))}
    </>
  )

  return (
    <div aria-label="Filter" className="k-project-view-overlay k-project-view-menu k-project-view-filter-menu" role="menu">
      {tool.tab === 'projects' ? (
        <>
          {updatedRows(tool.projectFilters.updated, tool.setProjectUpdatedFilter)}
          <Separator />
          <SectionLabel>Group</SectionLabel>
          {tool.facets.groups.length ? tool.facets.groups.map((group) => (
            <MenuRow
              checked={tool.projectFilters.groupIds.includes(group.id)}
              key={group.id}
              kind="checkbox"
              onClick={() => tool.toggleProjectGroupFilter(group.id)}
            >
              <Check checked={tool.projectFilters.groupIds.includes(group.id)} />
              <span className="k-project-view-menu-name">{groupLabels.get(group.id) ?? group.name}</span><Count>{group.count}</Count>
            </MenuRow>
          )) : <div className="k-project-view-menu-help">No groups yet</div>}
        </>
      ) : (
        <>
          <SectionLabel>Kind</SectionLabel>
          {/* The kinds' own words (R331): Part and Sub-assembly. */}
          {([['Part', 'part'], ['Sub-assembly', 'subassembly']] as const).map(([label, kind]) => (
            <MenuRow
              checked={tool.partFilters.kinds.includes(kind)}
              key={kind}
              kind="checkbox"
              onClick={() => tool.togglePartKindFilter(kind)}
            >
              <ProjectViewPartGlyph kind={kind} /><Check checked={tool.partFilters.kinds.includes(kind)} />
              <span className="k-project-view-menu-name">{label}</span><Count>{tool.facets.kinds[kind]}</Count>
            </MenuRow>
          ))}
          <Separator />
          <SectionLabel>Project</SectionLabel>
          {tool.facets.projects.map((project) => (
            <MenuRow
              checked={tool.partFilters.projectIds.includes(project.id)}
              key={project.id}
              kind="checkbox"
              onClick={() => tool.togglePartProjectFilter(project.id)}
            >
              <Check checked={tool.partFilters.projectIds.includes(project.id)} />
              <span className="k-project-view-menu-name">{project.name}</span><Count>{project.count ?? EMPTY_DISPLAY}</Count>
            </MenuRow>
          ))}
          <Separator />
          {updatedRows(tool.partFilters.updated, tool.setPartUpdatedFilter)}
        </>
      )}
      <Separator />
      <MenuRow onClick={tool.clearFilters} quiet>Clear all filters</MenuRow>
    </div>
  )
}

function Segmented<T extends string>({
  label,
  onChange,
  options,
  value,
}: {
  label: string
  onChange: (value: T) => void
  options: ReadonlyArray<readonly [string, T]>
  value: T
}) {
  return (
    <div className="k-project-view-adjust-segment-row">
      <span className="k-project-view-adjust-label">{label}</span>
      <span className="k-project-view-adjust-segment">
        {options.map(([text, option]) => (
          <button
            aria-pressed={value === option}
            className={value === option ? 'is-active' : ''}
            key={option}
            onClick={() => onChange(option)}
            type="button"
          >
            {text}
          </button>
        ))}
      </span>
    </div>
  )
}

export function ProjectViewAdjustMenu({
  onClose,
  sortOpen,
  toggleSort,
  tool,
}: {
  onClose: () => void
  sortOpen: boolean
  toggleSort: () => void
  tool: ProjectCatalogTool
}) {
  const projectMode = tool.tab === 'projects'
  const sortOptions = projectMode
    ? ([['Updated', 'updated'], ['Name', 'name'], ['Created', 'created']] as const)
    : ([['Updated', 'updated'], ['Name', 'name'], ['Assembly order', 'assembly']] as const)
  const sortLabel = sortOptions.find(([, value]) => value === tool.sort)?.[0] ?? 'Updated'
  const columns = projectMode
    ? ([['Part number', 'pn'], ['Rev', 'rev'], ['Updated', 'updated'], ['Group', 'group'], ['Parts', 'parts']] as const)
    : ([['Part number', 'pn'], ['Project', 'project'], ['Rev', 'rev'], ['Updated', 'updated'], ['Parent', 'parent']] as const)

  return (
    <div aria-label="Display options" className="k-project-view-overlay k-project-view-menu k-project-view-adjust-menu" role="menu">
      {projectMode ? (
        <Segmented
          label="Group by"
          onChange={tool.setGroupBy}
          options={[['None', 'none'], ['Group', 'group']]}
          value={tool.groupBy}
        />
      ) : null}
      <div className={`k-project-view-adjust-sort${sortOpen ? ' is-open' : ''}`}>
        <MenuRow onClick={toggleSort}>
          <span>Sort by</span><span className="k-project-view-adjust-meta">{sortLabel}</span>
          <span className="k-project-view-menu-disclosure"><KyumiIcon className="k-project-view-menu-chevron" name="chevron" /></span>
        </MenuRow>
        {sortOpen ? (
          <div aria-label="Sort by" className="k-project-view-overlay k-project-view-menu k-project-view-sort-menu" role="menu">
            {sortOptions.map(([label, value]) => (
              <MenuRow key={value} onClick={() => { tool.setSort(value); toggleSort() }}>
                <span>{label}</span>
                {tool.sort === value ? <KyumiIcon className="k-project-view-sort-check" name="check" /> : null}
              </MenuRow>
            ))}
          </div>
        ) : null}
      </div>
      <Segmented
        label="View format"
        onChange={tool.setDensity}
        options={[['Compact', 'compact'], ['Roomy', 'roomy']]}
        value={tool.density}
      />
      <Separator />
      <SectionLabel>Columns</SectionLabel>
      {columns.map(([label, column]) => {
        const checked = projectMode
          ? tool.projectColumns.includes(column as ProjectViewProjectColumn)
          : tool.partColumns.includes(column as ProjectViewPartColumn)
        return (
          <MenuRow
            checked={checked}
            key={column}
            kind="checkbox"
            onClick={() => projectMode
              ? tool.toggleProjectColumn(column as ProjectViewProjectColumn)
              : tool.togglePartColumn(column as ProjectViewPartColumn)}
          >
            <Check checked={checked} />{label}
          </MenuRow>
        )
      })}
      <Separator />
      <MenuRow onClick={() => { tool.resetViewPreferences(); onClose() }} quiet>Reset to default</MenuRow>
    </div>
  )
}
