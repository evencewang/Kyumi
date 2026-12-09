import type { DfmItem, IssuePriority } from '@/types'

export const DFM_PRIORITY_VALUES = ['low', 'medium', 'high', 'critical'] as const satisfies readonly IssuePriority[]
export const DFM_PRIORITY_SORT_VALUES = ['critical', 'high', 'medium', 'low'] as const satisfies readonly IssuePriority[]

export const DEFAULT_DFM_PRIORITY: IssuePriority = 'medium'

export const PRIORITY_LABEL: Record<IssuePriority, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  critical: 'Critical',
}

export const PRIORITY_COLOR: Record<IssuePriority, string> = {
  critical: '#EF4444',
  high: '#F97316',
  medium: '#F59E0B',
  low: '#0D9488',
}

export const PRIORITY_DOT_CLASS: Record<IssuePriority, string> = {
  critical: 'bg-[#EF4444]',
  high: 'bg-[#F97316]',
  medium: 'bg-[#F59E0B]',
  low: 'bg-kyumi-teal',
}

/** The badges borrow the severity colours one to one (critical, high as Major, medium as Minor), so they read the app's
 * one Critical (5.31), one Major and one Minor (5.26). */
export const PRIORITY_BADGE_CLASS: Record<IssuePriority, string> = {
  critical: 'bg-[var(--x-app-sev-critical-bg)] text-[var(--x-app-sev-critical)]',
  high: 'bg-[var(--x-app-sev-major-bg)] text-[var(--x-app-sev-major)]',
  medium: 'bg-[var(--x-app-sev-minor-bg)] text-[var(--x-app-sev-minor)]',
  low: 'bg-kyumi-teal-light text-kyumi-teal dark:text-foreground',
}

export const PRIORITY_ORDER: Record<IssuePriority, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
}

export function getDfmItemRecencyTime(item: DfmItem): number {
  const value = item.latestActivityAt ?? item.updatedAt ?? item.createdAt
  return value ? Date.parse(value) || 0 : 0
}

export function compareDfmItemsByPriority(a: DfmItem, b: DfmItem): number {
  const priorityDelta = PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority]
  if (priorityDelta !== 0) return priorityDelta

  const recencyDelta = getDfmItemRecencyTime(b) - getDfmItemRecencyTime(a)
  if (recencyDelta !== 0) return recencyDelta

  const pinDelta = a.pinNumber - b.pinNumber
  if (pinDelta !== 0) return pinDelta

  return a.id.localeCompare(b.id)
}

export function compareDfmItemsByRecency(a: DfmItem, b: DfmItem): number {
  const recencyDelta = getDfmItemRecencyTime(b) - getDfmItemRecencyTime(a)
  if (recencyDelta !== 0) return recencyDelta

  const priorityDelta = PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority]
  if (priorityDelta !== 0) return priorityDelta

  const pinDelta = a.pinNumber - b.pinNumber
  if (pinDelta !== 0) return pinDelta
  return a.id.localeCompare(b.id)
}

export function sortDfmItemsByPriority(items: readonly DfmItem[]): DfmItem[] {
  return [...items].sort(compareDfmItemsByPriority)
}

export function sortDfmItemsByRecency(items: readonly DfmItem[]): DfmItem[] {
  return [...items].sort(compareDfmItemsByRecency)
}

export type DfmSortDirection = 'asc' | 'desc'

export function getDfmItemCreatedTime(item: DfmItem): number {
  return item.createdAt ? Date.parse(item.createdAt) || 0 : 0
}

/** Sort by priority. `asc` = low → high (low first); `desc` = high → low (critical first). */
export function sortDfmItemsByPriorityDirection(items: readonly DfmItem[], direction: DfmSortDirection): DfmItem[] {
  // PRIORITY_ORDER ranks critical=0 … low=3, so ascending priority (low first) reverses it.
  const factor = direction === 'asc' ? -1 : 1
  return [...items].sort((a, b) => {
    const delta = (PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority]) * factor
    if (delta !== 0) return delta
    const pinDelta = a.pinNumber - b.pinNumber
    if (pinDelta !== 0) return pinDelta
    return a.id.localeCompare(b.id)
  })
}

/** Sort by creation time. `asc` = earliest → latest (oldest first); `desc` = newest first. */
export function sortDfmItemsByCreatedDirection(items: readonly DfmItem[], direction: DfmSortDirection): DfmItem[] {
  const factor = direction === 'asc' ? 1 : -1
  return [...items].sort((a, b) => {
    const delta = (getDfmItemCreatedTime(a) - getDfmItemCreatedTime(b)) * factor
    if (delta !== 0) return delta
    const pinDelta = a.pinNumber - b.pinNumber
    if (pinDelta !== 0) return pinDelta
    return a.id.localeCompare(b.id)
  })
}
