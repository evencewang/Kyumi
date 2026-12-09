/**
 * One command identity across its retries, for the Issue's own commands.
 *
 * The up-rev and draft clients already hold this rule
 * (`newUprevCommandIdentity`, `newDraftCommandIdentity`: "A command keeps one
 * identity across its retries, so a retry is the same command"). The Issue
 * family replays from its own `collaboration_command_receipts` on
 * `X-Operation-ID` (contract §4.5), so a fresh id per press defeats the
 * receipt: an archive whose answer was lost would be sent as a second
 * command and refused, instead of replaying as done.
 *
 * The store is keyed by verb and subject, and holds the body it was minted
 * for:
 *
 * - the same verb, subject and body gives the same id, so a retry replays;
 * - a changed body mints a new id, because it is a different command;
 * - an answer lets the id go, so the next press is a new command;
 * - a definite refusal (a 4xx with a code) lets it go too; an uncertain
 *   failure (network, timeout, `certainty: 'uncertain'`) keeps it, because
 *   the command may have landed;
 * - a press made while the same command is still out joins it rather than
 *   sending a second, so a double press sends once.
 *
 * The body key carries everything the request carries, the `expected_version`
 * of the bodiless lifecycle verbs included: a command made against a newer
 * version is a new command, so an id kept through a lost answer can never be
 * re-sent beside a version the server has moved past (G4 fix 2).
 */

interface HeldCommand {
  bodyKey: string
  operationId: string
  inFlight: Promise<unknown> | null
}

/** A command whose answer never came back may have landed: it is sent again as it was. */
export function issueCommandAnswerLost(error: unknown): boolean {
  return Boolean(error)
    && typeof error === 'object'
    && (error as { certainty?: unknown }).certainty === 'uncertain'
}

/**
 * The server met this identifier on another request (409
 * `idempotency_conflict`). It can only mean the id this store kept has gone
 * stale, so the id is let go and the same press goes again under a fresh one,
 * once (G4 fix 2).
 */
function issueCommandIdentityStale(error: unknown): boolean {
  return Boolean(error)
    && typeof error === 'object'
    && (error as { code?: unknown }).code === 'idempotency_conflict'
}

export interface IssueCommandIdentities {
  /** The id this verb holds for this subject, minted on the first press. */
  identityFor: (verb: string, subjectId: string, body?: unknown) => string
  /** Let the id go: the next press is a new command. */
  settle: (verb: string, subjectId: string) => void
  /** True while a press of this verb on this subject is still out. */
  pending: (verb: string, subjectId: string) => boolean
  /**
   * Run the command under its identity. A press made while the same one is
   * still out joins it, so exactly one command goes out.
   */
  run: <T>(
    verb: string,
    subjectId: string,
    body: unknown,
    execute: (operationId: string) => Promise<T>,
  ) => Promise<T>
}

export function createIssueCommandIdentities(
  mint: () => string = () => crypto.randomUUID(),
): IssueCommandIdentities {
  const held = new Map<string, HeldCommand>()
  // A pipe cannot appear in a verb name or a uuid, so no two intents
  // share a key.
  const keyOf = (verb: string, subjectId: string) => `${verb}|${subjectId}`

  const identityFor = (verb: string, subjectId: string, body?: unknown): string => {
    const key = keyOf(verb, subjectId)
    const bodyKey = JSON.stringify(body ?? null)
    const current = held.get(key)
    if (current && current.bodyKey === bodyKey) return current.operationId
    const operationId = mint()
    held.set(key, { bodyKey, operationId, inFlight: null })
    return operationId
  }

  const settle = (verb: string, subjectId: string) => {
    held.delete(keyOf(verb, subjectId))
  }

  const pending = (verb: string, subjectId: string) => (
    held.get(keyOf(verb, subjectId))?.inFlight != null
  )

  const run = <T>(
    verb: string,
    subjectId: string,
    body: unknown,
    execute: (operationId: string) => Promise<T>,
  ): Promise<T> => {
    const key = keyOf(verb, subjectId)
    const joined = held.get(key)?.inFlight
    if (joined) return joined as Promise<T>
    /**
     * An answer that never came keeps the identity, so the next press replays
     * the same command; anything the server judged lets it go.
     */
    const rest = (error: unknown) => {
      const now = held.get(key)
      if (issueCommandAnswerLost(error)) {
        // The identity stays; only the flight ends.
        if (now) now.inFlight = null
      } else held.delete(key)
    }
    // The retry below joins this same flight, which is in hand by then: it
    // is read only after the first answer has come back.
    let flight: Promise<T> | null = null
    const running: Promise<T> = (async () => {
      const operationId = identityFor(verb, subjectId, body)
      try {
        const answer = await execute(operationId)
        held.delete(key)
        return answer
      } catch (error) {
        if (!issueCommandIdentityStale(error)) {
          rest(error)
          throw error
        }
        // Once, under a fresh id: the press itself is unchanged.
        held.delete(key)
        const fresh = identityFor(verb, subjectId, body)
        const minted = held.get(key)
        if (minted) minted.inFlight = flight
        try {
          const answer = await execute(fresh)
          held.delete(key)
          return answer
        } catch (again) {
          rest(again)
          throw again
        }
      }
    })()
    flight = running
    // The identity is minted inside the flight, before its first await, so
    // the entry is in the store by the time this line runs.
    const entry = held.get(key)
    if (entry) entry.inFlight = running
    return running
  }

  return { identityFor, settle, pending, run }
}
