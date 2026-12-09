import { useCallback, useRef, useState } from 'react'

import {
  issueRefusalLine,
  type MasterNodeTreeIssueRefusalVerb,
} from './issue-refusals'

/**
 * One command with its identity, its pending flag, its refusal line and its
 * retry (G5 fix 1, code 1, 17, 19).
 *
 * The identity itself lives in the runtime (`createIssueCommandIdentities`),
 * above every surface, so a retry of any verb replays rather than raising a
 * second command. What each surface used to hand-roll around it is here:
 *
 * - `pending` is true while the command is out, and a second press made in
 *   that window is ignored rather than sent again;
 * - `line` is the verb's §6 line once the server has refused, cleared on the
 *   next press and on the answer, so the same button retries (principle 13);
 * - a surface that has closed behind the press hands the line to `announce`
 *   instead, which is where the toasts stay until the card's item 6 moves
 *   them.
 *
 * The hook changes no visible word: it words every refusal through
 * `issueRefusalLine`, the one table the side card already reads.
 */
export interface MasterNodeTreeIssueCommand<A extends readonly unknown[], T> {
  /** Send it. The answer comes back, or `undefined` when it was refused or held. */
  run: (...args: A) => Promise<T | undefined>
  /** True while this command is out. */
  pending: boolean
  /** The refusal on screen, or null. */
  line: string | null
  /** Put the line away (leaving the surface, or dismissing the ask). */
  clearLine: () => void
}

export interface MasterNodeTreeIssueCommandOptions<A extends readonly unknown[], T> {
  /** The line's home when the surface the press was made on has closed. */
  announce?: (line: string) => void
  /** A synchronous reason not to send at all: read only, a draft half typed. */
  blocked?: () => boolean
  /**
   * A gate shared with the sibling verbs, so one command out holds the rest:
   * the Issue's own close, reopen, archive, restore and delete share one.
   */
  hold?: { current: boolean }
  /** What to do with the answer, inside the command's own pending window. */
  onDone?: (answer: T, ...args: A) => void
  /** What to do with the refusal before its line lands (the reopen's WHO ask). */
  onRefused?: (error: unknown) => void
  /**
   * The words. The default is the side card's §6 table; a surface that must
   * read the Issue again before it words a version clash passes its own.
   */
  word?: (
    error: unknown,
    verb: MasterNodeTreeIssueRefusalVerb,
  ) => string | Promise<string>
}

export function useIssueCommand<A extends readonly unknown[], T>(
  verb: MasterNodeTreeIssueRefusalVerb,
  send: (...args: A) => Promise<T>,
  options: MasterNodeTreeIssueCommandOptions<A, T> = {},
): MasterNodeTreeIssueCommand<A, T> {
  const { announce, blocked, hold, onDone, onRefused, word } = options
  // The flag the surface draws, and the one the next press reads: a second
  // press lands before React has painted the first, so the gate is a ref.
  const pendingRef = useRef(false)
  const [pending, setPending] = useState(false)
  const [line, setLine] = useState<string | null>(null)
  const clearLine = useCallback(() => { setLine(null) }, [])
  const latest = useRef({ announce, blocked, hold, onDone, onRefused, send, word })
  latest.current = { announce, blocked, hold, onDone, onRefused, send, word }

  const run = useCallback(async (...args: A): Promise<T | undefined> => {
    const now = latest.current
    if (pendingRef.current) return undefined
    if (now.hold?.current) return undefined
    if (now.blocked?.()) return undefined
    pendingRef.current = true
    if (now.hold) now.hold.current = true
    setPending(true)
    setLine(null)
    try {
      const answer = await now.send(...args)
      now.onDone?.(answer, ...args)
      return answer
    } catch (error) {
      now.onRefused?.(error)
      const worded = await (now.word ?? issueRefusalLine)(error, verb)
      if (now.announce) now.announce(worded)
      else setLine(worded)
      return undefined
    } finally {
      pendingRef.current = false
      if (now.hold) now.hold.current = false
      setPending(false)
    }
  }, [verb])

  return { run, pending, line, clearLine }
}
