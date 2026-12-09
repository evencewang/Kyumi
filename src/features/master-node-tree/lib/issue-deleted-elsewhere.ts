import type { QueryClient } from '@tanstack/react-query'

/**
 * Card 5.31 (5.24 call 5): an Issue deleted by someone else, as the organisation stream's `issue.changed.v1`
 * (`deleted`) tells it. The freshness hook hands it over before it removes the Issue's reads, so a side card that
 * shows that Issue closes it quietly, as its own delete does, and never reads it again: a read of a deleted Issue is a
 * 404 nobody asked for (G4 fix 4), and the view would read "Issue unavailable". The 3D viewer hears the same event
 * through its pins service (5.24).
 *
 * Kept per query client, the one both sides share, so two apps (or two tests) never hear each other.
 */
export interface IssueDeletedElsewhere {
  projectId: string
  issueId: string
}

type Listener = (event: IssueDeletedElsewhere) => void

const channels = new WeakMap<QueryClient, Set<Listener>>()

const listenersOf = (client: QueryClient) => {
  let listeners = channels.get(client)
  if (!listeners) {
    listeners = new Set()
    channels.set(client, listeners)
  }
  return listeners
}

/** Tells every side card on this client; a listener that throws is reported and the others still hear it. */
export function announceIssueDeleted(client: QueryClient, event: IssueDeletedElsewhere): void {
  for (const listener of [...(channels.get(client) ?? [])]) {
    try { listener(event) } catch (error) { (globalThis.reportError ?? console.error)(error) }
  }
}

/** Hears the deletes announced on this client; the returned function stops. */
export function onIssueDeleted(client: QueryClient, listener: Listener): () => void {
  const listeners = listenersOf(client)
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
