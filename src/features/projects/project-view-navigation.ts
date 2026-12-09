import type { ProjectViewPart } from './project-view-model'

export function projectViewOpenPartPath(part: ProjectViewPart): string {
  const query = new URLSearchParams({ part: part.id })
  if (part.releaseNodeId) query.set('node', part.releaseNodeId)
  if (part.occurrencePath) query.set('origin', part.occurrencePath)
  return `/project/${encodeURIComponent(part.projectId)}?${query.toString()}`
}

/** "Open project" keeps the Product Tree on screen and selects the exact
 * occurrence when one is available. */
export function projectViewOpenProjectAtPartPath(part: ProjectViewPart): string {
  const projectPath = `/project/${encodeURIComponent(part.projectId)}`
  const query = new URLSearchParams({ selected: part.id })
  if (part.occurrencePath) query.set('occ', part.occurrencePath)
  return `${projectPath}?${query.toString()}`
}
