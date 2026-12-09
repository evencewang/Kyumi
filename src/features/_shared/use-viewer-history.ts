import { useCallback, useRef, useState } from 'react'

/**
 * One reversible viewer edit. `undo`/`redo` re-apply full target state (a whole
 * draft array, a markup's whole stroke list, a callout's whole payload), so
 * repeated ordinary undo/redo converge under last-write-wins even while server
 * writes are in flight. An unknown legacy restore briefly holds history while
 * its required human severity choice is unresolved.
 */
export interface ViewerHistoryCommand {
  undo: () => void
  redo: () => void
}

export interface ViewerHistory {
  record: (command: ViewerHistoryCommand) => void
  undo: () => void
  redo: () => void
  /**
   * Forget one command (both stacks). Used when its server write failed: the
   * error is toasted once and the step leaves the history instead of retrying.
   */
  discard: (command: ViewerHistoryCommand) => void
  /** Hold one async Undo before it writes again. Toolbar flags and keyboard
   * callbacks both stop until it settles; a new edit/reset invalidates it. */
  holdForUndo: (command: ViewerHistoryCommand, onSuperseded?: () => void) => {
    valid: () => boolean
    release: () => void
  }
  canUndo: boolean
  canRedo: boolean
  reset: () => void
}

/**
 * Undo/redo for one opening of the 2D viewer (Jimmy, 18 Sep 2026, D25-2): the
 * viewer creates it once, the markup and GD&T tools record into the same stack,
 * and it dies with the viewer. It never touches comments, pins, or any other
 * workspace state.
 */
export function useViewerHistory(): ViewerHistory {
  // Stacks live in refs so handlers always pop the freshest state - rapid
  // repeated undo/redo (e.g. holding ⌘Z) stays correct without re-render races.
  // The can-undo/redo booleans are mirrored into state for rendering, so refs
  // are never read during render.
  const undoStack = useRef<ViewerHistoryCommand[]>([])
  const redoStack = useRef<ViewerHistoryCommand[]>([])
  const holds = useRef(new Map<symbol, () => void>())
  const [flags, setFlags] = useState({ canUndo: false, canRedo: false })

  const syncFlags = useCallback(() => {
    const available = holds.current.size === 0
    setFlags({ canUndo: available && undoStack.current.length > 0, canRedo: available && redoStack.current.length > 0 })
  }, [])

  const clearHolds = useCallback(() => {
    const cancel = [...holds.current.values()]
    holds.current.clear()
    for (const settle of cancel) settle()
  }, [])

  const holdForUndo = useCallback((command: ViewerHistoryCommand, onSuperseded: () => void = () => undefined) => {
    if (redoStack.current.at(-1) !== command || holds.current.size > 0) {
      return { valid: () => false, release: () => undefined }
    }
    const token = Symbol('pending viewer undo')
    holds.current.set(token, onSuperseded)
    syncFlags()
    return {
      valid: () => holds.current.has(token) && redoStack.current.at(-1) === command,
      release: () => {
        if (holds.current.delete(token)) syncFlags()
      },
    }
  }, [syncFlags])

  const record = useCallback(
    (command: ViewerHistoryCommand) => {
      undoStack.current.push(command)
      if (holds.current.size > 0) clearHolds()
      redoStack.current = [] // a fresh edit invalidates the redo branch
      syncFlags()
    },
    [clearHolds, syncFlags],
  )

  const undo = useCallback(() => {
    if (holds.current.size > 0) return
    const command = undoStack.current.pop()
    if (!command) return
    redoStack.current.push(command)
    syncFlags()
    command.undo()
  }, [syncFlags])

  const redo = useCallback(() => {
    if (holds.current.size > 0) return
    const command = redoStack.current.pop()
    if (!command) return
    undoStack.current.push(command)
    syncFlags()
    command.redo()
  }, [syncFlags])

  const discard = useCallback((command: ViewerHistoryCommand) => {
    undoStack.current = undoStack.current.filter((entry) => entry !== command)
    redoStack.current = redoStack.current.filter((entry) => entry !== command)
    syncFlags()
  }, [syncFlags])

  const reset = useCallback(() => {
    undoStack.current = []
    redoStack.current = []
    clearHolds()
    syncFlags()
  }, [clearHolds, syncFlags])

  return { record, undo, redo, discard, holdForUndo, canUndo: flags.canUndo, canRedo: flags.canRedo, reset }
}
