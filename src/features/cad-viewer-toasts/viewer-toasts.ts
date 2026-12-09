/**
 * App toasts inside the lab viewer (card 5.8; 40.1A to 40.6A, CC6, CC7, CC16, CC78): while a 3D viewer is open an app
 * toast drops into the lab's toast lane (`slots.toastLane`, card 2.26), drawn by the package's `renderToast` in the lab
 * notice's look: 8 px under the lab's line (its spot when the line is empty), centred on the model, newest on top, at
 * most 3, the lab line's fade and slide. Elsewhere, or with no lane, the app's own toast shows as today (40.5A).
 *
 * The lane holds each toast's time itself when given a `duration` (CC78): 4 s as the app's own toasts (sonner's), or the
 * toast's own (the archive toast's 6 s Undo, R127), and pauses it while a lab menu is open.
 */

import { appToastIcon } from './app-toast-icons'

/** The app's toast types (sonner's). */
export type AppToastType = 'success' | 'info' | 'warning' | 'error'

/** CC6 / CC16: success and info are the lab's white message, a warning yellow, an error red (the MX3b rule). */
export const TOAST_KIND: Record<AppToastType, 'message' | 'warning' | 'error'> = {
  success: 'message',
  info: 'message',
  warning: 'warning',
  error: 'error',
}

/** The app's own time on screen (sonner's default), for a toast that names none (CC78). */
export const APP_TOAST_MS = 4000

/** The house undo toast's time on screen, and so how long its Undo can be pressed (R127). */
export const UNDO_TOAST_MS = 6000

export interface AppToast {
  text: string
  type?: AppToastType
  /** Actions such as Undo, drawn as the lab's text buttons (40.3A). */
  actions?: { label: string; run(): void }[]
  /** ms on screen; the app's 4 s when absent. */
  duration?: number
  icon?: SVGElement
}

/** The package's `renderToast` (2.26): draws one toast into the lane and returns its teardown. */
export type RenderToast = (lane: HTMLElement, toast: {
  text: string
  kind: 'message' | 'warning' | 'error'
  icon?: SVGElement
  actions?: { label: string; run(): void }[]
  duration?: number
}) => () => void

export interface ViewerToasts {
  /** Shows the toast in the viewer's lane, or through the fallback when there is none; returns its teardown. */
  show(toast: AppToast): () => void
  /** Shows the toast in the viewer's lane only: its teardown, or null when there is no lane or the lane failed (the
   * failure reported), so the caller can show its own toast exactly as it was called (5.8b review item 4). */
  tryShow(toast: AppToast): (() => void) | null
  /** True while toasts go to the lane. */
  inViewer(): boolean
}

export function createViewerToasts(options: {
  /** The viewer's `slots.toastLane` while a 3D viewer is open, else null. */
  lane: () => HTMLElement | null
  /** The package's `renderToast`; without one, the app's own toast shows. */
  render: RenderToast | undefined
  /** The app's own toast, as elsewhere (40.5A). */
  fallback: (toast: AppToast) => void
  report?: (error: unknown) => void
}): ViewerToasts {
  const report = options.report ?? ((error: unknown) => (globalThis.reportError ?? console.error)(error))
  const target = () => {
    const lane = options.lane()
    return lane && lane.isConnected && options.render ? lane : null
  }
  const tryShow = (toast: AppToast): (() => void) | null => {
    const lane = target()
    if (!lane || !options.render) return null
    // A typed toast carries the app's own icon for its type (40.3A; 5.8b review item 3), unless it brings one.
    const type = toast.type
    const icon = toast.icon ?? (type ? appToastIcon(type, lane.ownerDocument) : undefined)
    try {
      return options.render(lane, {
        text: toast.text,
        kind: TOAST_KIND[type ?? 'info'],
        ...(icon ? { icon } : {}),
        ...(toast.actions?.length ? { actions: toast.actions } : {}),
        duration: toast.duration ?? APP_TOAST_MS,
      })
    } catch (error) {
      // A lane that fails is reported; the caller shows the toast the app's way.
      report(error)
      return null
    }
  }
  return {
    inViewer: () => target() !== null,
    tryShow,
    show: (toast) => {
      const shown = tryShow(toast)
      if (shown) return shown
      try { options.fallback(toast) } catch (error) { report(error) }
      return () => {}
    },
  }
}
