import { useCallback, useState } from 'react'

export type MasterNodeTreeRailDensity = 'baseline' | 'compact'

export interface MasterNodeTreeRailViewOptions {
  density: MasterNodeTreeRailDensity
  showRevisions: boolean
  showKindGlyphs: boolean
  /** "Issues on the stage" (R125, prototype R53): off until a person asks. */
  showStageIssues: boolean
  /**
   * "Picture on hover" (49.6, 58.14 A): the node card's picture shows on hover; on by default, and Reset all to
   * default turns it back on. Set from the MNT bar's TREE VIEW adjuster.
   */
  showHoverPicture: boolean
}

export interface MasterNodeTreeRailViewOptionsController
  extends MasterNodeTreeRailViewOptions {
  setDensity: (density: MasterNodeTreeRailDensity) => void
  setShowRevisions: (showRevisions: boolean) => void
  setShowKindGlyphs: (showKindGlyphs: boolean) => void
  setShowStageIssues: (showStageIssues: boolean) => void
  setShowHoverPicture: (showHoverPicture: boolean) => void
}

const STORAGE_PREFIX = 'kyumi:mnt:rail-view:v1:'

/**
 * Baseline, revisions shown, glyphs shown, the stage's issues off: what a
 * first visit reads. The stage's issues are off by default (R125) because the
 * canvas is about structure until a person asks it about work.
 */
const DEFAULTS: MasterNodeTreeRailViewOptions = {
  density: 'baseline',
  showRevisions: true,
  showKindGlyphs: true,
  showStageIssues: false,
  showHoverPicture: true,
}

export function railViewOptionsStorageKey(userId: string | undefined): string {
  return `${STORAGE_PREFIX}${encodeURIComponent(userId ?? 'anonymous')}`
}

/**
 * The three settings are the user's, not the project's: one key per user, read
 * on every project. Anything unreadable or malformed falls back to the
 * defaults rather than throwing — a rail that will not draw teaches nothing.
 */
function readStored(userId: string | undefined): MasterNodeTreeRailViewOptions {
  try {
    const raw = globalThis.localStorage?.getItem(railViewOptionsStorageKey(userId))
    if (!raw) return DEFAULTS
    const parsed = JSON.parse(raw) as Partial<MasterNodeTreeRailViewOptions>
    return {
      density: parsed.density === 'compact' ? 'compact' : 'baseline',
      showRevisions: parsed.showRevisions !== false,
      showKindGlyphs: parsed.showKindGlyphs !== false,
      // Off unless this person turned it on, so a stored setting from before
      // it existed reads as off rather than as on.
      showStageIssues: parsed.showStageIssues === true,
      // On unless this person turned it off (58.14 A), so a setting stored before it existed reads as on.
      showHoverPicture: parsed.showHoverPicture !== false,
    }
  } catch {
    return DEFAULTS
  }
}

function writeStored(
  userId: string | undefined,
  options: MasterNodeTreeRailViewOptions,
): void {
  try {
    globalThis.localStorage?.setItem(
      railViewOptionsStorageKey(userId),
      JSON.stringify(options),
    )
  } catch {
    // A storage that refuses the write still leaves the setting live this visit.
  }
}

export function useRailViewOptions(
  userId: string | undefined,
): MasterNodeTreeRailViewOptionsController {
  const [options, setOptions] = useState<MasterNodeTreeRailViewOptions>(
    () => readStored(userId),
  )

  const update = useCallback((patch: Partial<MasterNodeTreeRailViewOptions>) => {
    setOptions((current) => {
      const next = { ...current, ...patch }
      writeStored(userId, next)
      return next
    })
  }, [userId])

  return {
    ...options,
    setDensity: useCallback(
      (density: MasterNodeTreeRailDensity) => update({ density }),
      [update],
    ),
    setShowRevisions: useCallback(
      (showRevisions: boolean) => update({ showRevisions }),
      [update],
    ),
    setShowStageIssues: useCallback(
      (showStageIssues: boolean) => update({ showStageIssues }),
      [update],
    ),
    setShowKindGlyphs: useCallback(
      (showKindGlyphs: boolean) => update({ showKindGlyphs }),
      [update],
    ),
    setShowHoverPicture: useCallback(
      (showHoverPicture: boolean) => update({ showHoverPicture }),
      [update],
    ),
  }
}
