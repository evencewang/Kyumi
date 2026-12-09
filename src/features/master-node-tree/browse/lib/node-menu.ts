import type { KyumiGlyphName } from '@/design-system'

import type {
  MasterNodeTreeActionCapability,
  MasterNodeTreeActionId,
} from '../../structure-actions'
import type { MasterNodeTreeNodeKind } from '../../types'

/**
 * The right-click menus of a card and a rail row (01g, refs 1, 2, 5, 6): main
 * actions, then the view rows, then the structure rows, Remove… last in red.
 * Rows that do not apply are not drawn at all (5B); visitors and read-only
 * views keep the view rows only, and the write rows stay away while the
 * permissions are still loading.
 */

/** What one model or drawing file of the node's revision is, as the structure read says (01g-3). */
export interface MasterNodeTreeNodeFiles {
  /** The 3D model: none, still converting, failed, or ready. */
  model: 'ready' | 'converting' | 'failed' | null
  /** Whether a 2D drawing exists. */
  drawing: boolean
}

export type MasterNodeTreeNodeMenuAction =
  | 'open-3d'
  | 'open-2d'
  | 'add-files'
  | 'add-component'
  | 'issue'
  | 'revise'
  | 'locate'
  | 'focus-path'
  | 'expand'
  | 'collapse'
  | 'arrange'
  | MasterNodeTreeActionId

export interface MasterNodeTreeNodeMenuRow {
  action: MasterNodeTreeNodeMenuAction
  label: string
  glyph: KyumiGlyphName
  keys?: readonly string[]
  tone?: 'danger'
  /** Greyed with this reason, still run on a press (03d: Up-rev with no model yet says why in a toast). */
  inactiveReason?: string
}

export type MasterNodeTreeNodeMenuEntry = MasterNodeTreeNodeMenuRow | 'separator'

export interface MasterNodeTreeNodeMenuFacts {
  kind: MasterNodeTreeNodeKind
  /** A card's menu says "Show in rail", a rail row's "Show on canvas". */
  surface: 'card' | 'rail'
  /** Write rows may show: not a visitor, not a read-only view, permissions known. */
  writable: boolean
  /**
   * The files of the revision the node shows. Absent where the read does not
   * say: a part then offers Open 3D as its card's button always did.
   */
  files?: MasterNodeTreeNodeFiles | null
  /** The node's revision can take files (the side card's Add 2D/3D files). */
  canAddFiles: boolean
  /** The card's plus would run here (R306). */
  canAddComponent: boolean
  /** The card's own revision word: Up-rev (latest or an open draft), or none. */
  revisionVerb: 'Up-rev' | null
  /** Why the revision verb is greyed (03d: a part's first revision with no model yet), or none. */
  revisionVerbReason?: string | null
  /** Show focused path applies (01g-4): not on the master, not on the card already focused. */
  canFocusPath: boolean
  /** The node has children: Expand → or Collapse ← by whether its branch is open here. */
  branch: { expanded: boolean } | null
  /** The branch is open on the stage with children: "Arrange child nodes". */
  canArrange: boolean
  /** The structure rows, already in the menu's order and the master's labels. */
  structure: readonly MasterNodeTreeActionCapability[]
}

const STRUCTURE_GLYPHS: Record<MasterNodeTreeActionId, KyumiGlyphName> = {
  'create-definition': 'plus',
  'use-existing': 'connector',
  'edit-node': 'markup',
  'move-occurrence': 'move',
  'use-revision': 'recent',
  'remove-occurrence': 'trash',
}

/** The glyph a structure row wears in every menu (the ⋯ menus too, ref 3). */
export function masterNodeTreeStructureGlyph(action: MasterNodeTreeActionId): KyumiGlyphName {
  return STRUCTURE_GLYPHS[action]
}

/** The menu's heading: Part, Sub-assembly or Master. */
export function masterNodeTreeNodeMenuHeading(kind: MasterNodeTreeNodeKind): string {
  return kind === 'master' ? 'Master' : kind === 'component' ? 'Sub-assembly' : 'Part'
}

/** The open rows (01g-3): one per file that exists, or the way to add one. */
function openRows(facts: MasterNodeTreeNodeMenuFacts): MasterNodeTreeNodeMenuRow[] {
  const files = facts.files
  if (files === undefined || files === null) {
    // No file facts: a part keeps the one open row its card's button offers.
    return facts.kind === 'part' ? [{ action: 'open-3d', label: 'Open 3D', glyph: 'view-3d' }] : []
  }
  const rows: MasterNodeTreeNodeMenuRow[] = []
  // A model still converting, or one that failed, keeps its row: the viewer
  // says which (3C).
  if (files.model !== null) rows.push({ action: 'open-3d', label: 'Open 3D', glyph: 'view-3d' })
  if (files.drawing) rows.push({ action: 'open-2d', label: 'Open 2D', glyph: 'drawing' })
  if (rows.length === 0 && facts.writable && facts.canAddFiles) {
    rows.push({ action: 'add-files', label: 'Add 2D/3D files…', glyph: 'attach' })
  }
  return rows
}

export function masterNodeTreeNodeMenu(facts: MasterNodeTreeNodeMenuFacts): MasterNodeTreeNodeMenuEntry[] {
  const main: MasterNodeTreeNodeMenuRow[] = [...openRows(facts)]
  if (facts.writable) {
    if (facts.kind !== 'part' && facts.canAddComponent) {
      main.push({ action: 'add-component', label: 'Add component…', glyph: 'plus' })
    }
    main.push({ action: 'issue', label: 'Issue', glyph: 'thread' })
    if (facts.revisionVerb) {
      main.push({
        action: 'revise',
        label: facts.revisionVerb,
        glyph: 'up-rev',
        ...(facts.revisionVerbReason ? { inactiveReason: facts.revisionVerbReason } : {}),
      })
    }
  }

  const view: MasterNodeTreeNodeMenuRow[] = [
    facts.surface === 'card'
      ? { action: 'locate', label: 'Show in rail', glyph: 'locate' }
      : { action: 'locate', label: 'Show on canvas', glyph: 'locate' },
  ]
  if (facts.kind !== 'master' && facts.canFocusPath) {
    view.push({ action: 'focus-path', label: 'Show focused path', glyph: 'path' })
  }
  if (facts.branch) {
    view.push(facts.branch.expanded
      ? { action: 'collapse', label: 'Collapse', glyph: 'chevron', keys: ['←'] }
      : { action: 'expand', label: 'Expand', glyph: 'chevron', keys: ['→'] })
  }
  if (facts.canArrange) view.push({ action: 'arrange', label: 'Arrange child nodes', glyph: 'arrange' })

  // Only rows that would run: a greyed structure row is hidden (5B). The
  // master offers its edit row alone (R253).
  const usable = facts.writable
    ? facts.structure.filter((action) => (
      action.visible && action.availability === 'enabled' && !action.disabledReason
    ))
    : []
  const structure: MasterNodeTreeNodeMenuRow[] = usable
    .filter((action) => action.id !== 'remove-occurrence')
    .map((action) => ({ action: action.id, label: action.label, glyph: masterNodeTreeStructureGlyph(action.id) }))
  const remove = usable.find((action) => action.id === 'remove-occurrence')

  const groups: MasterNodeTreeNodeMenuRow[][] = [
    main,
    view,
    structure,
    remove ? [{ action: remove.id, label: remove.label, glyph: 'trash', tone: 'danger' }] : [],
  ]
  const entries: MasterNodeTreeNodeMenuEntry[] = []
  for (const group of groups) {
    if (group.length === 0) continue
    if (entries.length > 0) entries.push('separator')
    entries.push(...group)
  }
  return entries
}
