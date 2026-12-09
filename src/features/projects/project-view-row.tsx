import { useState } from 'react'
import type { CSSProperties, KeyboardEvent, MouseEvent } from 'react'
import { MoreHorizontal } from 'lucide-react'

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

import { ProjectRowActions } from './ProjectActions'
import {
  formatProjectViewRelativeTime,
  type ProjectViewDensity,
  type ProjectViewPart,
  type ProjectViewPartColumn,
  type ProjectViewProcessingState,
  type ProjectViewProject,
  type ProjectViewProjectColumn,
} from './project-view-model'
import { EMPTY_DISPLAY } from '@/lib/ui-copy'

/** CAD conversion, beside the name in the lists only: the rail, the side card
 * and the node cards are unchanged (R23-26 / R23-54). A new project reads
 * Importing until its STEP is in, a failed import included (R292). */
function ProcessingLabel({
  importing = false,
  state,
}: {
  importing?: boolean
  state: ProjectViewProcessingState | undefined
}) {
  if (importing) return <small>Importing</small>
  if (state !== 'processing' && state !== 'failed') return null
  return <small>{state === 'processing' ? 'Processing' : 'Processing failed'}</small>
}

export function ProjectViewProjectGlyph() {
  return (
    <svg aria-hidden="true" className="k-project-view-glyph-svg" viewBox="0 0 16 16">
      <path d="M6.27 2.21Q7.99 1.35 9.7 2.21L13.95 4.33Q15.67 5.19 13.95 6.05L9.7 8.17Q7.99 9.03 6.27 8.17L2.02 6.05Q0.31 5.19 2.02 4.33z" />
      <path d="M2 6.8 7.37 9.49Q8 9.8 8.63 9.49L14 6.8a.85.85 0 0 1 0 1.7L9.07 10.96Q8 11.5 6.93 10.96L2 8.5a.85.85 0 0 1 0-1.7z" />
      <path d="M2 9.4 7.37 12.09Q8 12.4 8.63 12.09L14 9.4a.85.85 0 0 1 0 1.7L9.07 13.56Q8 14.1 6.93 13.56L2 11.1a.85.85 0 0 1 0-1.7z" />
    </svg>
  )
}

export function ProjectViewPartGlyph({ kind }: { kind: ProjectViewPart['kind'] }) {
  return kind === 'subassembly' ? (
    <svg aria-hidden="true" className="k-project-view-glyph-svg" viewBox="0 0 16 16">
      <path fillRule="evenodd" d="M8 .9 1.6 4.6v6.8L8 15.1l6.4-3.7V4.6zM8 2.75l4.8 2.77v4.96L8 13.25l-4.8-2.77V5.52z" />
      <path d="M8 4.05 11.35 6 8 7.95 4.65 6z" />
    </svg>
  ) : (
    <svg aria-hidden="true" className="k-project-view-glyph-svg" viewBox="0 0 16 16">
      <path fillRule="evenodd" d="M2.4 3.6 8 1.1l5.6 2.5v8.8L8 14.9l-5.6-2.5zm1.6 1.1v6.6L8 13.15l4-1.85V4.7L8 2.85z" />
    </svg>
  )
}

function activateRow(event: KeyboardEvent<HTMLDivElement>, action: () => void) {
  if (event.target !== event.currentTarget) return
  if (event.key !== 'Enter' && event.key !== ' ') return
  event.preventDefault()
  action()
}

function RevisionCell({ revision }: { revision: string | null }) {
  return (
    <span className="k-project-view-cell k-project-view-cell--rev" role="cell">
      {!revision
        ? <span className="k-project-view-empty-value">{EMPTY_DISPLAY}</span>
        : <span className="k-project-view-rev-tag">Rev {revision}</span>}
    </span>
  )
}

export interface ProjectViewProjectRowManagement {
  archive: () => void
  restore: () => void
  /** Deletes a project still importing (R292); the Importing row's menu needs it. */
  cancelImport: () => void
  properties: () => void
  moveToGroup?: () => void
  groupOptions?: Array<{ id: string; name: string; count: number; checked: boolean; canManage: boolean }>
  addToGroup?: (groupId: string) => void
  createGroup?: () => void
  showParts: () => void
  deleteProject: () => void
  rename: () => void
}

export interface ProjectViewInlineRename {
  collision: boolean
  error: string | null
  pending: boolean
  value: string
  onCancel: () => void
  onChange: (value: string) => void
  onCommit: () => void
}

export function ProjectViewProjectRow({
  columns,
  density,
  focused,
  management,
  onOpen,
  onToggleSelected,
  project,
  renaming,
  selected,
}: {
  columns: ProjectViewProjectColumn[]
  density: ProjectViewDensity
  focused: boolean
  management?: ProjectViewProjectRowManagement
  onOpen: () => void
  onToggleSelected: () => void
  project: ProjectViewProject
  renaming?: ProjectViewInlineRename
  selected: boolean
}) {
  const openContextMenu = (event: MouseEvent<HTMLDivElement>) => {
    const trigger = event.currentTarget.querySelector<HTMLButtonElement>('[data-project-context-trigger]')
    if (!trigger) return
    event.preventDefault()
    event.stopPropagation()
    trigger.style.left = `${event.clientX}px`
    trigger.style.top = `${event.clientY}px`
    trigger.click()
  }
  const partsCount = project.partCount ?? null

  return (
    <div
      aria-label={`Open ${project.name}`}
      className={`k-project-view-row k-project-view-row--${density}${selected ? ' s-selected' : ''}${focused ? ' s-focus' : ''}`}
      data-project-id={project.id}
      onClick={renaming ? renaming.onCancel : onOpen}
      onContextMenu={openContextMenu}
      onKeyDown={(event) => {
        if (!renaming) activateRow(event, onOpen)
      }}
      role="row"
      tabIndex={0}
    >
      <span className="k-project-view-checkbox-slot" role="cell">
        <button
          aria-checked={selected}
          aria-label={`Select ${project.name}`}
          className={`k-project-view-checkbox${selected ? ' s-checked' : ''}`}
          onClick={(event) => {
            event.stopPropagation()
            onToggleSelected()
          }}
          role="checkbox"
          type="button"
        >
          {selected ? '✓' : null}
        </button>
      </span>
      <span className="k-project-view-glyph" role="cell"><ProjectViewProjectGlyph /></span>
      {renaming ? (
        <span
          className="k-project-view-rename-wrap"
          data-project-rename={project.id}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) renaming.onCancel()
          }}
          onClick={(event) => event.stopPropagation()}
          role="cell"
        >
          <span className="k-project-view-rename-field">
            <input
              aria-label={`Rename ${project.name}`}
              autoComplete="off"
              autoFocus
              className="k-input"
              disabled={renaming.pending}
              maxLength={200}
              onChange={(event) => renaming.onChange(event.target.value)}
              onFocus={(event) => event.currentTarget.select()}
              onKeyDown={(event) => {
                event.stopPropagation()
                if (event.key === 'Enter') {
                  event.preventDefault()
                  renaming.onCommit()
                }
                if (event.key === 'Escape') {
                  event.preventDefault()
                  renaming.onCancel()
                }
              }}
              value={renaming.value}
            />
          </span>
          {renaming.collision ? (
            <span className="k-project-view-rename-help">a project called this already exists · Enter does nothing, Escape reverts</span>
          ) : renaming.error ? (
            <span className="k-project-view-rename-help" role="alert">{renaming.error}</span>
          ) : null}
        </span>
      ) : <span className="k-project-view-name k-project-view-part-name" role="cell"><span>{project.name}</span><ProcessingLabel importing={project.status === 'creating'} state={project.processingState} /></span>}
      {columns.includes('pn') ? <span className="k-project-view-cell k-project-view-cell--pn" role="cell">{project.number || EMPTY_DISPLAY}</span> : null}
      {columns.includes('rev') ? <RevisionCell revision={project.revision} /> : null}
      {columns.includes('updated') ? <span className="k-project-view-cell k-project-view-cell--updated" role="cell">{formatProjectViewRelativeTime(project.contentUpdatedAt ?? null)}</span> : null}
      {columns.includes('group') ? <span className="k-project-view-cell k-project-view-cell--group" role="cell">{project.groupNames.join(', ') || EMPTY_DISPLAY}</span> : null}
      {columns.includes('parts') ? <span className="k-project-view-cell k-project-view-cell--parts" role="cell">{partsCount ?? EMPTY_DISPLAY}</span> : null}
      <span className="k-project-view-row-actions" role="cell">
        {management ? (
          <ProjectRowActions
            archived={project.status === 'archived'}
            importing={project.status === 'creating'}
            canDelete={project.permissions.includes('project.delete')}
            canRename={project.permissions.includes('project.update')}
            menuSideOffset={density === 'roomy' ? 11 : 7}
            onArchive={project.status === 'archived' ? management.restore : management.archive}
            onCancelImport={management.cancelImport}
            onDelete={management.deleteProject}
            onMoveToGroup={management.moveToGroup}
            groupOptions={management.groupOptions}
            onAddToGroup={management.addToGroup}
            onCreateGroup={management.createGroup}
            onOpen={onOpen}
            onProperties={project.permissions.includes('project.update') ? management.properties : undefined}
            onRename={management.rename}
            onShowParts={project.permissions.includes('files.read') ? management.showParts : undefined}
            projectName={project.name}
          />
        ) : null}
      </span>
    </div>
  )
}

export function ProjectViewPartRow({
  columns,
  density,
  focused,
  nested,
  onCopyPartNumber,
  onOpen,
  onOpenProject,
  onToggleCollapsed,
  part,
}: {
  columns: ProjectViewPartColumn[]
  density: ProjectViewDensity
  focused: boolean
  nested: boolean
  onCopyPartNumber: () => void
  onOpen: () => void
  onOpenProject: () => void
  onToggleCollapsed: () => void
  part: ProjectViewPart
}) {
  const [contextAnchor, setContextAnchor] = useState(false)
  const depth = nested ? part.depth ?? 0 : 0
  const openContextMenu = (event: MouseEvent<HTMLDivElement>) => {
    const trigger = event.currentTarget.querySelector<HTMLButtonElement>('[data-part-context-trigger]')
    if (!trigger) return
    event.preventDefault()
    event.stopPropagation()
    trigger.style.left = `${event.clientX}px`
    trigger.style.top = `${event.clientY}px`
    trigger.click()
  }
  const menuItem = (label: string, action?: () => void) => (
    <DropdownMenuItem
      className="k-menu__item k-project-view-row-menu-item"
      disabled={!action}
      onClick={() => action?.()}
    >
      {label}
    </DropdownMenuItem>
  )

  return (
    <div
      aria-label={`Open ${part.name}`}
      className={`k-project-view-row k-project-view-part-row k-project-view-row--${density}${focused ? ' s-focus' : ''}${depth > 0 ? ' is-nested' : ''}`}
      data-part-depth={depth}
      data-part-id={part.id}
      data-part-occurrence-key={part.occurrenceKey}
      onClick={onOpen}
      onContextMenu={openContextMenu}
      onKeyDown={(event) => activateRow(event, onOpen)}
      role="row"
      style={nested ? {
        marginLeft: `${depth * 24}px`,
        width: `calc(100% - ${depth * 24}px)`,
      } as CSSProperties : undefined}
      tabIndex={0}
    >
      <span className="k-project-view-checkbox-slot" role="cell">
        {nested && part.hasChildren ? (
          <button
            aria-expanded={!part.collapsed}
            aria-label={`${part.collapsed ? 'Expand' : 'Collapse'} ${part.name}`}
            className={`k-project-view-disclosure${part.collapsed ? '' : ' is-open'}`}
            data-part-disclosure={part.occurrenceKey}
            onClick={(event) => {
              event.stopPropagation()
              onToggleCollapsed()
            }}
            type="button"
          >
            <svg aria-hidden="true" viewBox="0 0 16 16">
              <path d="M6.2 3.4 5.1 4.5 8.6 8l-3.5 3.5 1.1 1.1L10.8 8z" />
            </svg>
          </button>
        ) : null}
      </span>
      <span className="k-project-view-glyph" role="cell"><ProjectViewPartGlyph kind={part.kind} /></span>
      <span className="k-project-view-name k-project-view-part-name" role="cell"><span>{part.name}</span><ProcessingLabel state={part.processingState} /></span>
      {columns.includes('pn') ? <span className="k-project-view-cell k-project-view-cell--pn" role="cell">{part.number || EMPTY_DISPLAY}</span> : null}
      {columns.includes('project') ? <span className="k-project-view-cell k-project-view-cell--project" role="cell">{part.projectName}</span> : null}
      {columns.includes('rev') ? <RevisionCell revision={part.revision} /> : null}
      {columns.includes('updated') ? <span className="k-project-view-cell k-project-view-cell--updated" role="cell">{formatProjectViewRelativeTime(part.updatedAt)}</span> : null}
      {columns.includes('parent') ? <span className="k-project-view-cell k-project-view-cell--parent" role="cell">{part.parentName}</span> : null}
      <span className="k-project-view-row-actions" role="cell">
        <div
          className="relative z-[2] flex items-center justify-end"
          onClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <DropdownMenu>
            <DropdownMenuTrigger
              aria-label={`Actions for ${part.name}`}
              className="k-project-view-row-menu-trigger"
              data-part-menu-trigger={part.name}
              onClick={() => setContextAnchor(false)}
              title={`Actions for ${part.name}`}
            >
              <MoreHorizontal aria-hidden="true" className="h-4 w-4" />
            </DropdownMenuTrigger>
            <DropdownMenuTrigger
              aria-hidden="true"
              className="k-project-view-row-context-trigger"
              data-part-context-trigger=""
              onClick={() => setContextAnchor(true)}
              tabIndex={-1}
            />
            <DropdownMenuContent
              align={contextAnchor ? 'start' : 'end'}
              alignOffset={contextAnchor ? 0 : -1}
              arrowPadding={contextAnchor ? 0 : undefined}
              className="k-menu k-project-view-row-menu"
              data-part-menu={part.name}
              sideOffset={contextAnchor ? 0 : density === 'roomy' ? 11 : 7}
            >
              {menuItem('Open', onOpen)}
              {menuItem('Open project', onOpenProject)}
              {menuItem('Copy part number', part.number ? onCopyPartNumber : undefined)}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </span>
    </div>
  )
}
