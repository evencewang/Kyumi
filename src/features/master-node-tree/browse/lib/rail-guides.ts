import type { MasterNodeTreeRailRow } from '../types'

/**
 * One piece of a rail row's guide lines (S3, option 5). A row draws one piece
 * per ancestor column, and an open parent with shown children adds its own
 * `down`:
 * - `tee`: the row's own column, a sibling follows (line on, elbow into the row);
 * - `end`: the row's own column on a last child (elbow only);
 * - `pipe`: a passing column whose ancestor has more children below;
 * - `blank`: a passing column whose ancestor's chain has ended (draws nothing);
 * - `down`: an open parent's own line, from under its chevron to the row bottom.
 */
export type RailGuidePieceKind = 'blank' | 'down' | 'end' | 'pipe' | 'tee'

export interface RailGuidePiece {
  kind: RailGuidePieceKind
  /** The column, 1 for the master's line. */
  depth: number
  /** The occurrence path of the parent whose line this piece is (line click). */
  owner: string
  /** On the path to the selection. */
  lit: boolean
  /** The elbow into the on-path child itself: lit, while the line below it is not. */
  reach: boolean
}

export interface RailGuideRow {
  pieces: readonly RailGuidePiece[]
  /** The pieces as one string, so a memo row compares one primitive. */
  key: string
  /** Position among the row's siblings, 1-based (`aria-posinset`). */
  posinset: number
  /** The row's sibling count (`aria-setsize`). */
  setsize: number
  /**
   * The one column of this row lit on the path to the selection (the selected
   * chain is one path, so a row has at most one), or 0. An on-path parent's
   * own `down` is lit as well; it follows from the row's own state.
   */
  litDepth: number
}

const LETTER: Record<RailGuidePieceKind, string> = {
  blank: 'b',
  down: 'd',
  end: 'e',
  pipe: 'p',
  tee: 't',
}

function pieceKey(piece: RailGuidePiece): string {
  return `${LETTER[piece.kind]}${piece.depth}${piece.lit ? 'l' : ''}${piece.reach ? 'r' : ''}`
}

/**
 * The guide pieces, position in group and lit column of every rail row, in one
 * pass over the flat rows (design.md 2). Pure; memoise it on `rows`.
 *
 * A selection hidden in a collapsed branch lights the path into the collapsed
 * parent and stops there (REVIEW 2.4, kept).
 */
export function buildRailGuides(
  rows: readonly MasterNodeTreeRailRow[],
): readonly RailGuideRow[] {
  const count = rows.length
  const levels = rows.map((row) => row.level)
  const paths = rows.map((row) => row.occurrence.occurrencePath)
  const onPath = rows.map((row) => row.selected || row.containsSelectedDescendant)

  // Last among its siblings, from the bottom: a row at level L is last when no
  // row at L follows before a shallower one.
  const isLast = new Array<boolean>(count)
  const siblingBelow: boolean[] = []
  for (let index = count - 1; index >= 0; index -= 1) {
    const level = levels[index]!
    isLast[index] = !siblingBelow[level]
    siblingBelow[level] = true
    siblingBelow.length = level + 1
  }

  // Ancestors by level, from the top: `ancestors[i][a]` is the row index of
  // row i's ancestor at level a.
  const ancestors: number[][] = []
  const open: number[] = []
  for (let index = 0; index < count; index += 1) {
    const level = levels[index]!
    open.length = level
    ancestors.push(open.slice(0, level))
    open[level] = index
  }

  // Siblings share their parent row (or none, at the top).
  const parentOf = (index: number) => {
    const level = levels[index]!
    return level > 1 ? ancestors[index]![level - 1] ?? -1 : -1
  }
  const setsizeByParent = new Map<number, number>()
  const posinset = new Array<number>(count)
  for (let index = 0; index < count; index += 1) {
    const parent = parentOf(index)
    const next = (setsizeByParent.get(parent) ?? 0) + 1
    setsizeByParent.set(parent, next)
    posinset[index] = next
  }

  // Each on-path parent's on-path child, the row its lit line runs down to.
  const pathChild = new Map<number, number>()
  for (let index = 0; index < count; index += 1) {
    if (!onPath[index]) continue
    const parent = parentOf(index)
    if (parent >= 0 && onPath[parent] && !rows[parent]!.selected) pathChild.set(parent, index)
  }

  return rows.map((row, index) => {
    const level = levels[index]!
    const pieces: RailGuidePiece[] = []
    let litDepth = 0
    for (let depth = 1; depth < level; depth += 1) {
      const owner = ancestors[index]![depth] ?? -1
      const own = depth + 1 === level
      const child = own ? index : ancestors[index]![depth + 1] ?? index
      const kind: RailGuidePieceKind = own
        ? (isLast[index] ? 'end' : 'tee')
        : (isLast[child] ? 'blank' : 'pipe')
      const target = owner >= 0 ? pathChild.get(owner) : undefined
      const lit = target !== undefined && index <= target
      if (lit) litDepth = depth
      pieces.push({
        kind,
        depth,
        owner: owner >= 0 ? paths[owner]! : '',
        lit,
        reach: lit && index === target,
      })
    }
    if (row.expanded && (levels[index + 1] ?? 0) > level) {
      pieces.push({
        kind: 'down',
        depth: level,
        owner: paths[index]!,
        lit: onPath[index]! && !row.selected,
        reach: false,
      })
    }
    return {
      pieces,
      key: pieces.map(pieceKey).join('|'),
      posinset: posinset[index]!,
      setsize: setsizeByParent.get(parentOf(index))!,
      litDepth,
    }
  })
}
