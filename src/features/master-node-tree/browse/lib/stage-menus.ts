/**
 * One menu at a time on the stage (01f-follow, 7A): a card's revision list,
 * the "On the stage" menu, and 01g's right-click menu. Opening one tells the
 * others, and the open one closes; the last one opened wins.
 */
const STAGE_MENU_OPEN = 'k-mnt-stage-menu-open'

/**
 * The controls that open a stage menu. A press on one while another menu is
 * open closes that menu and still reaches its control, so the next menu opens
 * in the same click; any other outside press is swallowed as before.
 */
export const STAGE_MENU_OPENER = '[data-mnt-card-action="revisions"], .k-mnt-list-node'

export function isStageMenuOpener(target: EventTarget | null): boolean {
  const element = target instanceof Element
    ? target
    : target instanceof Node ? target.parentElement : null
  return element?.closest(STAGE_MENU_OPENER) != null
}

/** Says a stage menu has opened; `owner` is the one that stays open. */
export function announceStageMenuOpen(owner: object): void {
  if (typeof document === 'undefined') return
  document.dispatchEvent(new CustomEvent(STAGE_MENU_OPEN, { detail: owner }))
}

/** Calls `close` whenever a stage menu other than `owner` opens; returns the unsubscribe. */
export function onOtherStageMenuOpen(owner: object, close: () => void): () => void {
  const listener = (event: Event) => {
    if ((event as CustomEvent<unknown>).detail !== owner) close()
  }
  document.addEventListener(STAGE_MENU_OPEN, listener)
  return () => document.removeEventListener(STAGE_MENU_OPEN, listener)
}

/**
 * Ctrl+click on a Mac is the secondary click: the browser opens the context
 * menu with it, so a pan or a drag must not also begin (01g).
 */
export function isMacSecondaryPress(event: { button: number; ctrlKey: boolean }): boolean {
  if (event.button !== 0 || !event.ctrlKey || typeof navigator === 'undefined') return false
  const platform = (navigator as Navigator & { userAgentData?: { platform?: string } })
    .userAgentData?.platform ?? navigator.platform ?? ''
  return /mac/i.test(platform)
}

/** The keyboard's way to a context menu: the menu key, or Shift+F10 (01g). */
export function isContextMenuKey(event: { key: string; shiftKey: boolean }): boolean {
  return event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')
}

let stopKeyboardEchoGuard: (() => void) | null = null

/**
 * The keyboard's menu press can also reach the page as a native `contextmenu`
 * event (Windows sends one with the key's release, which a cancelled keydown
 * does not stop), and that would open the menu a second time (01g review).
 * Called when a key opens a menu from `origin`: the one keyboard-made
 * `contextmenu` (not a right button's) that lands inside `origin` within a
 * second is swallowed. A pointer press first lets the guard go.
 */
export function swallowContextMenuKeyEcho(origin: Element): void {
  if (typeof window === 'undefined') return
  stopKeyboardEchoGuard?.()
  const swallow = (event: MouseEvent) => {
    if (event.button === 2 || !(event.target instanceof Node) || !origin.contains(event.target)) return
    event.preventDefault()
    event.stopPropagation()
    stop()
  }
  const stop = () => {
    window.removeEventListener('contextmenu', swallow, true)
    window.removeEventListener('pointerdown', stop, true)
    window.clearTimeout(timer)
    if (stopKeyboardEchoGuard === stop) stopKeyboardEchoGuard = null
  }
  window.addEventListener('contextmenu', swallow, true)
  window.addEventListener('pointerdown', stop, true)
  const timer = window.setTimeout(stop, 1000)
  stopKeyboardEchoGuard = stop
}

/** Where a menu opened from the keyboard hangs: under the focused control, flipping above it. */
export function menuAnchorFor(element: Element): { x: number; y: number; flipAboveY: number } {
  const rect = element.getBoundingClientRect()
  return { x: rect.left, y: rect.bottom, flipAboveY: rect.top }
}

/**
 * The stage's overlays, where no canvas menu opens (01g): a card's revision
 * list and add dialog, the "On the stage" menu, the levels box.
 */
export const STAGE_OVERLAY = [
  '.k-mnt-revision-hopper',
  '.k-mnt-browse-card__add-layer',
  '.k-mnt-browse-list__menu',
  '.k-mnt-stage-issues',
  '[role="dialog"]',
  '[role="menu"]',
  '[role="listbox"]',
].join(', ')
