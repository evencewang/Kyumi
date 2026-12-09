import type { ReactNode } from 'react'
import { toast as sonner, type ExternalToast } from 'sonner'

import type { AppToastType, ViewerToasts } from './viewer-toasts'

/**
 * The app's toast calls, through one door (card 5.8b, CC102): while a 3D viewer is open and shown, a toast goes to that
 * viewer's lane (`ViewerToasts`, 40.1A to 40.6A); everywhere else, and for a toast the lane cannot draw (a React
 * message, an option the lab has no look for), it is the app's own sonner toast as today (40.5A). The call shape is
 * sonner's, so a caller changes only its import.
 */

const open: ViewerToasts[] = []

/** The open viewer's toasts, while it is mounted (the lab viewer host); the last one registered is the one shown. */
export function registerViewerToasts(toasts: ViewerToasts): () => void {
  open.push(toasts)
  return () => {
    const at = open.lastIndexOf(toasts)
    if (at >= 0) open.splice(at, 1)
  }
}

/** The lane draws text, one action and a time; anything else stays the app's own toast. */
const LANE_OPTIONS = new Set(['description', 'action', 'duration', 'id'])

const teardowns = new Map<string | number, () => void>()
let nextId = 0

type Message = ReactNode | (() => ReactNode)
type Kind = AppToastType | 'default'

function inLane(kind: Kind, message: Message, options?: ExternalToast): string | number | null {
  const viewer = open.at(-1)
  if (!viewer?.inViewer() || typeof message !== 'string') return null
  if (options && Object.keys(options).some((key) => !LANE_OPTIONS.has(key))) return null
  const description = options?.description
  if (description !== undefined && typeof description !== 'string') return null
  // A toast that stays until dismissed (Infinity) is sonner's, as called (5.8b review item 4).
  const duration = options?.duration
  if (duration !== undefined && !Number.isFinite(duration)) return null
  const given = options?.action
  const action = given && typeof given === 'object' && 'label' in given && 'onClick' in given
    && typeof given.label === 'string' ? given : null
  if (given && !action) return null
  const id = options?.id ?? `viewer-toast-${++nextId}`
  teardowns.get(id)?.()
  // The action runs as sonner runs it: `onClick(event)`, then the toast goes unless the action prevented it, so an
  // Undo cannot be pressed twice (5.8b review item 1).
  const run = action ? () => {
    let prevented = false
    const event = {
      get defaultPrevented() { return prevented },
      preventDefault() { prevented = true },
    }
    action.onClick(event as never)
    if (!prevented) remove()
  } : null
  const teardown = viewer.tryShow({
    text: description ? `${message} ${description}` : message,
    ...(kind === 'default' ? {} : { type: kind }),
    ...(action && run ? { actions: [{ label: action.label as string, run }] } : {}),
    ...(duration !== undefined ? { duration } : {}),
  })
  // A lane that failed: sonner's own toast, exactly as called (5.8b review item 4).
  if (!teardown) return null
  function remove() {
    if (teardowns.get(id) === remove) teardowns.delete(id)
    teardown!()
  }
  teardowns.set(id, remove)
  return id
}

function kindToast(kind: Kind) {
  return (message: Message, ...rest: [options?: ExternalToast]): string | number => {
    const id = inLane(kind, message, rest[0])
    if (id !== null) return id
    // Handed on exactly as called, so the app's own toast is the call it always was.
    return kind === 'default' ? sonner(message, ...rest) : sonner[kind](message, ...rest)
  }
}

/** sonner's `toast`, through the open viewer's lane first (CC102). */
export const appToast = Object.assign(kindToast('default'), {
  success: kindToast('success'),
  info: kindToast('info'),
  warning: kindToast('warning'),
  error: kindToast('error'),
  dismiss(id?: string | number) {
    if (id === undefined) {
      for (const teardown of [...teardowns.values()]) teardown()
      return sonner.dismiss()
    }
    const teardown = teardowns.get(id)
    if (teardown) {
      teardown()
      return id
    }
    return sonner.dismiss(id)
  },
})
