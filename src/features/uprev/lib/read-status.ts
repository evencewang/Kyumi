/** Where a window's read stands: its rows while out, one line with Retry when refused, a sentence when gone. */
export type UprevReadStatus = 'ready' | 'loading' | 'error' | 'gone'

/** A read that answered 404: the draft or the ask is gone. */
export function readGone(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { status?: unknown }).status === 404
}
