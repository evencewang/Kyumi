/**
 * The lab viewer's lazy chunk (LabViewerHost: the module, its stylesheet and its copy of three.js). One import for the
 * keeper and the slot, which render it with `lazy()`, and for the preload, so Vite shares the module.
 */
export const loadLabViewerHost = () => import('./LabViewerHost')

let preloadAsked = false

/**
 * The viewer's code, fetched when the browser is next idle (open-importing-projects design D6): a surface that shows a
 * CAD model the person can open asks for it, so the open does not wait for the chunk. Once per page, and only where
 * the browser can say it is idle (`requestIdleCallback`); elsewhere the chunk loads when a model opens, as before.
 */
export function preloadLabViewer(): void {
  if (preloadAsked || typeof requestIdleCallback !== 'function') return
  preloadAsked = true
  requestIdleCallback(() => {
    loadLabViewerHost().catch(() => { preloadAsked = false })
  }, { timeout: 5_000 })
}
