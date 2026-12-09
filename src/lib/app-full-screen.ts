import { useEffect } from 'react'

import { isViewerTextEntry } from '@/components/viewer-pass-through-keys'

/**
 * Full screen is the browser's, for the whole app (card 03a, KYU-230; supersedes the lab's own mode, 2.60).
 * Cmd+Shift+F, Ctrl+Shift+F and the viewer's View menu toggle it anywhere in the app; closing the viewer keeps it.
 * After entering, Chromium's Keyboard Lock takes Escape, so a short Esc stays with the page (the viewer's own Escape)
 * and holding Esc leaves, the browser's own behaviour. Browsers without Keyboard Lock leave on Esc as they always do.
 */

type KeyboardLock = { lock?: (keys?: string[]) => Promise<void>; unlock?: () => void }

function keyboard(): KeyboardLock | undefined {
  return (navigator as Navigator & { keyboard?: KeyboardLock }).keyboard
}

let unlockInstalled = false

/** Once per page: the Escape lock ends with full screen, however it ended. */
function installUnlock() {
  if (unlockInstalled || typeof document === 'undefined') return
  unlockInstalled = true
  document.addEventListener('fullscreenchange', () => {
    if (document.fullscreenElement) return
    try {
      keyboard()?.unlock?.()
    } catch {
      // Nothing to unlock.
    }
  })
}

installUnlock()

export function isAppFullScreen(): boolean {
  return Boolean(document.fullscreenElement)
}

/** Leaves full screen, or enters it on the whole page and locks Escape. A refused request changes nothing. */
export async function toggleAppFullScreen(): Promise<void> {
  installUnlock()
  try {
    if (document.fullscreenElement) {
      await document.exitFullscreen()
      return
    }
    await document.documentElement.requestFullscreen()
    await keyboard()?.lock?.(['Escape'])
  } catch {
    // Refused (no user gesture, a policy, an unsupported browser): nothing visible happens.
  }
}

/** The app's full screen chord: Cmd+Shift+F or Ctrl+Shift+F, no Alt, by the key's place (any layout). */
export function isAppFullScreenChord(event: KeyboardEvent): boolean {
  return event.shiftKey && (event.metaKey || event.ctrlKey) && !event.altKey && event.code === 'KeyF'
}

/**
 * One window keydown listener in the capture phase, ahead of the viewer's own (bubble) listener: the viewer's keymap
 * skips an event already handled, so the chord toggles once. Text entry and an input method composing keep the key;
 * a held chord's repeats only keep the browser's own Cmd+Shift+F away.
 */
export function useAppFullScreenShortcut() {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || !isAppFullScreenChord(event)) return
      if (isViewerTextEntry(event.target)) return
      event.preventDefault()
      if (event.repeat) return
      void toggleAppFullScreen()
    }
    window.addEventListener('keydown', onKeyDown, { capture: true })
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true })
  }, [])
}
