import { useCallback, useEffect, useState } from 'react'
import type { WorkspaceTool } from '@/features/_shared'
import {
  DEFAULT_MARKUP_TOOL_PREFS,
  normalizeMarkupToolPrefs,
  resolveMarkupColor,
  type MarkupToolId,
  type MarkupToolPrefs,
  type MarkupToolPrefPatch,
} from '@/features/markup'

export interface WorkspacePrefs {
  activeTool: WorkspaceTool
  /** Per markup tool: colour + width, Shape's rectangle/ellipse, Text's size. */
  markupTools: MarkupToolPrefs
  sidebarCollapsed: boolean
  expandedMilestone: string | null
  /**
   * Containment-tree rows the user folded away, per project. Browser-local
   * like the rest of this file: it is how one person likes to look at a tree,
   * not a fact about the project, and syncing it would make two people fight
   * over the same rows.
   *
   * Keyed by project because one flat list was one list for every project at
   * once. Nothing prunes either shape today — the same ids accumulate, now
   * under a key each. What the key buys is that pruning *becomes* possible:
   * a flat list cannot tell which project an id belonged to, so it could never
   * drop one safely.
   *
   * Stored values are occurrence ROW KEYS: versioned `o1.…` paths. Part-ID
   * entries left by older browser releases are intentionally inert because
   * the vocabularies are disjoint. No migration can safely guess which use of
   * a reused Part the person had folded, so unmatched entries simply leave the
   * occurrence expanded.
   */
  collapsedPartIdsByProject: Record<string, string[]>
}

const STORAGE_KEY = 'kyumi:workspace-prefs'

const DEFAULTS: WorkspacePrefs = {
  activeTool: 'cursor',
  markupTools: DEFAULT_MARKUP_TOOL_PREFS,
  sidebarCollapsed: false,
  expandedMilestone: null,
  collapsedPartIdsByProject: {},
}

export type StoredWorkspacePrefs = Partial<Omit<WorkspacePrefs, 'activeTool'>> & {
  activeTool?: WorkspaceTool | 'annotate'
  /** Pre-25b: one colour and one width, which were the pen's. */
  markupColor?: string
  markupStrokeWidth?: number
  annotateColor?: string
  annotateStrokeWidth?: number
  /** Pre-scoping: folded rows for every project in one list. */
  collapsedPartIds?: string[]
}

/** Exported for the stored-preferences migration tests. */
export function normalizeWorkspacePrefs(parsed: StoredWorkspacePrefs): Partial<WorkspacePrefs> {
  const { activeTool, annotateColor, annotateStrokeWidth, markupColor, markupStrokeWidth, ...prefs } = parsed
  const legacyExpandedMilestoneKey = ['expanded', 'Phase'].join('')
  const legacyExpandedMilestone = (parsed as Record<string, unknown>)[legacyExpandedMilestoneKey]
  const normalized = { ...prefs } as Partial<WorkspacePrefs> & Record<string, unknown>
  delete normalized[legacyExpandedMilestoneKey]
  // Dropped rather than migrated: this pooled every project's folded rows into
  // one list and never recorded which project any id came from, so there is
  // nothing to assign it to. Re-folding a branch costs one click; guessing
  // wrong hides someone's tree.
  delete normalized.collapsedPartIds
  // Pre-25b there was one colour and one width for all markup; they were the
  // pen's, so that is where they land.
  const legacyColor = markupColor ?? annotateColor
  const legacyWidth = markupStrokeWidth ?? annotateStrokeWidth
  const markupTools = normalizeMarkupToolPrefs(prefs.markupTools)
  if (legacyColor !== undefined) markupTools.pen.color = resolveMarkupColor(legacyColor)
  if (typeof legacyWidth === 'number') {
    markupTools.pen = normalizeMarkupToolPrefs({ pen: { ...markupTools.pen, width: legacyWidth } }).pen
  }
  if (activeTool) {
    const nextTool = activeTool === 'annotate' ? 'markup' : activeTool
    // Markup and GD&T only have controls while a comment/composer owns their
    // draft. Rehydrating either mode creates an unescapable control-less canvas.
    normalized.activeTool = nextTool === 'markup' || nextTool === 'gdt' ? 'cursor' : nextTool
  }
  normalized.markupTools = markupTools
  if (normalized.expandedMilestone === undefined
    && (typeof legacyExpandedMilestone === 'string' || legacyExpandedMilestone === null)) {
    normalized.expandedMilestone = legacyExpandedMilestone
  }
  return normalized
}

function loadFromStorage(): WorkspacePrefs {
  if (typeof window === 'undefined') return DEFAULTS
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return DEFAULTS
    const parsed = JSON.parse(raw) as StoredWorkspacePrefs
    // Merge so newly added fields pick up defaults when the stored blob predates them.
    return { ...DEFAULTS, ...normalizeWorkspacePrefs(parsed) }
  } catch {
    return DEFAULTS
  }
}

function saveToStorage(prefs: WorkspacePrefs) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs))
  } catch {
    // quota exceeded or private mode - safe to ignore, state still works in memory
  }
}

/**
 * Per-browser persistence for workspace view state (active tool, sidebar
 * collapse, etc.). Reads from localStorage on mount, syncs on every change.
 * Zoom/pan are intentionally NOT included - they're file-specific and reset
 * as the user switches drawings.
 */
export function useWorkspacePrefs() {
  const [prefs, setPrefs] = useState<WorkspacePrefs>(loadFromStorage)

  useEffect(() => {
    saveToStorage(prefs)
  }, [prefs])

  const update = useCallback(<K extends keyof WorkspacePrefs>(key: K, value: WorkspacePrefs[K]) => {
    setPrefs((prev) => (prev[key] === value ? prev : { ...prev, [key]: value }))
  }, [])

  /** Change one markup tool's colour, its width, Shape's kind or Text's size. */
  const updateMarkupTool = useCallback((tool: MarkupToolId, patch: MarkupToolPrefPatch) => {
    setPrefs((prev) => ({
      ...prev,
      markupTools: {
        ...prev.markupTools,
        [tool]: { ...prev.markupTools[tool], ...patch },
      },
    }))
  }, [])

  return { prefs, setPrefs, update, updateMarkupTool }
}
