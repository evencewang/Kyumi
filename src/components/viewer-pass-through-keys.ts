/**
 * The keys that pass through the CAD viewer to the app and the browser while a
 * 3D screen is open (R2-3A; 25.8C, 17.3A). Every other key on the page is the
 * lab viewer's, header included, and no other app single-letter shortcut acts
 * there. `CommandPalette` beside this file owns the first row. The inventory
 * is `docs/cad-viewer-keys.md`.
 */
export const VIEWER_PASS_THROUGH_KEYS = [
  { keys: '⌘K / Ctrl+K', owner: 'The command palette (CommandPalette.tsx)' },
  {
    keys: '⌘, Ctrl or Alt with a key the viewer does not bind; F1 to F12',
    owner: 'The browser and the system',
  },
  { keys: 'Any key typed into a text field', owner: 'The field' },
] as const

/**
 * The viewer's own chords that carry ⌘, Ctrl or Alt, per platform, as the lab
 * keymap binds them (`lab-keymap.js`: Undo and Redo, Ctrl+Shift+arrows to pan,
 * and full screen mode, 2.60). They stay the viewer's.
 *
 * Card 4.16 (B9-6, MC 1B): each set also holds the other system's Undo and
 * Redo, and both hold ⌘⇧F and Ctrl+Shift+F. The viewer's Keyboard setting
 * (2.62) picks the Mac or Windows chords, and `isMac` here reads the platform,
 * which cannot see that setting: with Windows chosen on a Mac the viewer takes
 * Ctrl+Z, and with Mac chosen on Windows it takes ⌘Z. On a Mac with Mac keys
 * the lab also takes ⌃⇧F, its fallback where the browser keeps ⌘⇧F (2.60).
 */
const PAN_CHORDS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].map((arrow) => `Ctrl+Shift+${arrow}`)
const MAC_CHORDS = ['Cmd+Z', 'Cmd+Shift+Z']
const WINDOWS_CHORDS = ['Ctrl+Z', 'Ctrl+Y', 'Ctrl+Shift+Z']
const FULL_SCREEN_CHORDS = ['Cmd+Shift+F', 'Ctrl+Shift+F']
const VIEWER_MODIFIED_CHORDS = {
  mac: new Set([...MAC_CHORDS, ...WINDOWS_CHORDS, ...FULL_SCREEN_CHORDS, ...PAN_CHORDS]),
  windows: new Set([...WINDOWS_CHORDS, ...MAC_CHORDS, ...FULL_SCREEN_CHORDS, ...PAN_CHORDS]),
} as const

const MODIFIER_KEYS = new Set(['Alt', 'AltGraph', 'Control', 'Meta', 'Shift', 'OS'])
/** The lab's text entry (`escape-priority.js` escapeFocusKind): these fields keep every key. */
const TEXT_ENTRY_INPUTS = new Set(['text', 'number', 'search', 'email', 'url', 'password'])

type KeyEventLike = Pick<KeyboardEvent, 'key' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'> & {
  target: EventTarget | null
}

/** Typing: a text input, a textarea or anything editable. */
export function isViewerTextEntry(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable || target.closest('[contenteditable=""], [contenteditable="true"]')) return true
  if (target instanceof HTMLTextAreaElement) return true
  return target instanceof HTMLInputElement && TEXT_ENTRY_INPUTS.has(target.type.toLowerCase())
}

/** The chord as the lab names it: [Ctrl+][Cmd+][Alt+][Shift+]Key. */
function chordOf(event: KeyEventLike): string {
  const key = event.key.length === 1 ? event.key.toUpperCase() : event.key
  return `${event.ctrlKey ? 'Ctrl+' : ''}${event.metaKey ? 'Cmd+' : ''}${event.altKey ? 'Alt+' : ''}${event.shiftKey ? 'Shift+' : ''}${key}`
}

/**
 * True when a keydown belongs to the app or the browser rather than the
 * viewer on a 3D screen: Cmd+K, a browser or system chord, or typing. A bare
 * modifier is not one (the viewer holds Alt to pause snapping), nor is
 * Shift+F10, the viewer's own menu key.
 */
export function isViewerPassThroughKey(event: KeyEventLike, { isMac }: { isMac: boolean }): boolean {
  if (isViewerTextEntry(event.target)) return true
  if (MODIFIER_KEYS.has(event.key)) return false
  // `]` and `[` typed with AltGr (Windows sends Ctrl and Alt) or Option (Mac) stay the viewer's Next and Previous
  // issue (R4-8A, 2.16e; 4.5a review).
  if ((event.key === ']' || event.key === '[') && event.altKey && !event.metaKey) return false
  if (/^F([1-9]|1[0-2])$/.test(event.key)) {
    return !(event.key === 'F10' && event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey)
  }
  if (!event.metaKey && !event.ctrlKey && !event.altKey) return false
  return !VIEWER_MODIFIED_CHORDS[isMac ? 'mac' : 'windows'].has(chordOf(event))
}

const APP_DIALOG = [
  '[role="dialog"][data-open]', '[role="alertdialog"][data-open]',
  '[role="dialog"][data-state="open"]', '[role="alertdialog"][data-state="open"]',
  // The card's own confirms (the Issue delete) are drawn only while open.
  '[role="alertdialog"][aria-modal="true"]',
].join(', ')

/**
 * The app's own, on a 3D screen: anything outside the lab viewer's root (`.kcv`), and the Issue content the app draws
 * into the lab side card's body slot (`.side-card-body-slot`, 4.4). Everything else inside `.kcv` is the lab's.
 */
export function isAppsOwn(element: Element): boolean {
  return !element.closest('.kcv') || Boolean(element.closest('.side-card-body-slot'))
}

/** A text field of the app's own (not one of the lab's: those keep their own keys, a GD&T bar's Escape included). */
export function isAppTextEntry(target: EventTarget | null): boolean {
  return target instanceof Element && isViewerTextEntry(target) && isAppsOwn(target)
}

/**
 * An app dialog is open (the discard question, a delete confirm): its keys, Escape included, are its own (19.1B). The
 * viewer's own panels are not app dialogs; any alertdialog in the side card's slot is (the Issue delete confirm, the
 * inline "Remove this pin?").
 */
export function appDialogOpen(doc: Document = document): boolean {
  const shown = (element: Element) => !element.closest('[hidden]')
  return [...doc.querySelectorAll(APP_DIALOG)].some((dialog) => shown(dialog) && isAppsOwn(dialog))
    || [...doc.querySelectorAll('.side-card-body-slot [role="alertdialog"]')].some(shown)
}

/** An app menu is open (the Filter menu, an Issue's "…"): it owns every key while open, as the lab's own menus do. */
export function appMenuOpen(doc: Document = document): boolean {
  return [...doc.querySelectorAll('[role="menu"]')].some((menu) => !menu.closest('[hidden]') && isAppsOwn(menu))
}
