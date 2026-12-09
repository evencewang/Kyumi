/**
 * Per-viewer conveniences kept in localStorage (add-live-presence D7): hide others' cursors, share my pointer, and
 * the staging-only "show my own other tabs" check. Every read and write tolerates blocked storage.
 */

const HIDE_CURSORS_KEY = 'kyumi:presence-hide-cursors'
const SHARE_POINTER_KEY = 'kyumi:presence-share-pointer'
const DEBUG_SELF_KEY = 'kyumi:presence-debug-self'

function read(storage: () => Storage, key: string): string | null {
  try {
    return storage().getItem(key)
  } catch {
    return null
  }
}

function write(storage: () => Storage, key: string, value: string): void {
  try {
    storage().setItem(key, value)
  } catch {
    // Private mode or blocked storage: the choice lasts for this page only.
  }
}

const local = () => window.localStorage

export interface PresencePreferences {
  hideCursors: boolean
  sharePointer: boolean
  debugSelf: boolean
}

export function readPresencePreferences(): PresencePreferences {
  return {
    hideCursors: read(local, HIDE_CURSORS_KEY) === '1',
    sharePointer: read(local, SHARE_POINTER_KEY) !== '0',
    debugSelf: read(local, DEBUG_SELF_KEY) === '1',
  }
}

export function writeHideCursors(value: boolean): void {
  write(local, HIDE_CURSORS_KEY, value ? '1' : '0')
}

export function writeSharePointer(value: boolean): void {
  write(local, SHARE_POINTER_KEY, value ? '1' : '0')
}

/** 16 random bytes as 22 base64url characters. */
export function newTabSessionId(random: (bytes: Uint8Array<ArrayBuffer>) => void = (bytes) => { crypto.getRandomValues(bytes) }): string {
  const bytes = new Uint8Array(16)
  random(bytes)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

let pageSessionId: string | null = null

/**
 * This tab's session id, fresh for every page load and kept in memory only. A duplicated tab copies sessionStorage,
 * so a stored id would let the copy replace the original's connection; a reload instead leaves with an explicit
 * `leave` on pagehide, so nothing needs the id to survive it.
 */
export function tabSessionId(): string {
  pageSessionId ??= newTabSessionId()
  return pageSessionId
}
