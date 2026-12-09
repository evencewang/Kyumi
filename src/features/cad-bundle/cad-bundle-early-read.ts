import type { CommandTransport } from '@/features/_shared'

import { readCadBundle, type CadBundleRead } from './cad-bundle-read'

/**
 * The open's first bundle read, started with the viewer's code (open-importing-projects design D6): the 3D slot asks
 * for it as an open starts, while the lazy viewer chunk and the settings read are on their way, and the viewer's first
 * read takes it instead of asking again (`viewerCadBundleReads`, with the same transport: the app's own on both sides).
 * A queueing read, the very read the viewer would make; never the display download, which only the viewer's load
 * starts. Held per file version for 10 s, then dropped unread.
 */

export interface EarlyCadBundleRead {
  read: CadBundleRead
  /** `performance.now()` when the answer arrived (the open's `readyDetected` time). */
  receivedAt: number
}

const EARLY_READ_LIFE_MS = 10_000

interface Held {
  answer: Promise<EarlyCadBundleRead>
  startedAt: number
  transport: CommandTransport | undefined
}

const held = new Map<string, Held>()

function dropExpired(now: number): void {
  for (const [fileVersionId, entry] of held) {
    if (now - entry.startedAt >= EARLY_READ_LIFE_MS) held.delete(fileVersionId)
  }
}

/** Starts the open's first read of a file version, unless one is already held for it with this transport. */
export function startEarlyCadBundleRead(fileVersionId: string, { transport }: { transport?: CommandTransport } = {}): void {
  const now = performance.now()
  dropExpired(now)
  const entry = held.get(fileVersionId)
  if (entry && entry.transport === transport) return
  const answer = readCadBundle(fileVersionId, undefined, transport)
    .then((read) => ({ read, receivedAt: performance.now() }))
  // A failed early read is no one's failure: the viewer reads on its own then.
  answer.catch(() => {})
  held.set(fileVersionId, { answer, startedAt: now, transport })
}

/**
 * The held read of a file version for a reader with the same transport: null when none was started for it, or when it
 * is older than 10 s. It stays held until `dropEarlyCadBundleRead`, so an open that ends while it waits (StrictMode's
 * first effect) leaves it for the next.
 */
export function earlyCadBundleRead(
  fileVersionId: string,
  transport: CommandTransport | undefined,
): Promise<EarlyCadBundleRead> | null {
  const entry = held.get(fileVersionId)
  if (!entry || entry.transport !== transport) return null
  if (performance.now() - entry.startedAt < EARLY_READ_LIFE_MS) return entry.answer
  held.delete(fileVersionId)
  return null
}

/** The held read has been used (or has failed): the next open of the file version reads afresh. */
export function dropEarlyCadBundleRead(fileVersionId: string, answer: Promise<EarlyCadBundleRead>): void {
  if (held.get(fileVersionId)?.answer === answer) held.delete(fileVersionId)
}
