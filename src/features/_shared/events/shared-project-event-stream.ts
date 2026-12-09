import {
  runProjectEventStream as runProjectEventConnection,
  type RunProjectEventStreamOptions,
} from './project-event-stream'
import type { ProjectEventStreamHandlers } from './types'

interface Subscriber {
  handlers: ProjectEventStreamHandlers
  finish: () => void
}

interface SharedStream {
  controller: AbortController
  subscribers: Map<symbol, Subscriber>
  readyCursor: string | null
}

const streams = new Map<string, SharedStream>()

function streamKey(options: RunProjectEventStreamOptions): string {
  const base = `${options.baseUrl.replace(/\/$/, '')}:${options.userId}`
  // One key per scope id. In organisation mode every consumer in the page lands
  // on the same key, which is what makes the whole page cost one connection.
  // The scope kind is part of the key: the two scopes issue different cursors,
  // so an id that happened to match across them must never share a connection.
  return options.organizationId
    ? `${base}:organization:${options.organizationId}`
    : `${base}:project:${options.projectId}`
}

async function broadcast(
  stream: SharedStream,
  invoke: (handlers: ProjectEventStreamHandlers) => void | Promise<void>,
): Promise<void> {
  await Promise.allSettled(
    [...stream.subscribers.values()].map(({ handlers }) => invoke(handlers)),
  )
}

function createSharedStream(
  key: string,
  options: RunProjectEventStreamOptions,
): SharedStream {
  const stream: SharedStream = {
    controller: new AbortController(),
    subscribers: new Map(),
    readyCursor: null,
  }
  streams.set(key, stream)

  void runProjectEventConnection({
    ...options,
    signal: stream.controller.signal,
    handlers: {
      onReady: async (cursor, meta) => {
        stream.readyCursor = cursor
        await broadcast(stream, (handlers) => handlers.onReady(cursor, meta))
      },
      onEvent: (event) => broadcast(stream, (handlers) => handlers.onEvent(event)),
      onGap: (event) => broadcast(stream, (handlers) => handlers.onGap(event)),
      onResyncRequired: (cursor) => (
        broadcast(stream, (handlers) => handlers.onResyncRequired(cursor))
      ),
      onAccessRevoked: () => broadcast(stream, (handlers) => handlers.onAccessRevoked?.()),
    },
  }).finally(() => {
    if (streams.get(key) === stream) streams.delete(key)
    for (const subscriber of stream.subscribers.values()) subscriber.finish()
    stream.subscribers.clear()
  })

  return stream
}

/**
 * Multiplex every in-page consumer for one user/project onto one physical SSE
 * request. Each feature keeps its own invalidation handler and lifetime.
 */
export function runSharedProjectEventStream(
  options: RunProjectEventStreamOptions,
): Promise<void> {
  if (options.signal.aborted) return Promise.resolve()

  const key = streamKey(options)
  const stream = streams.get(key) ?? createSharedStream(key, options)
  const token = Symbol(key)

  return new Promise((resolve) => {
    let finished = false
    const finish = () => {
      if (finished) return
      finished = true
      options.signal.removeEventListener('abort', unsubscribe)
      resolve()
    }
    const unsubscribe = () => {
      stream.subscribers.delete(token)
      finish()
      if (stream.subscribers.size > 0) return
      if (streams.get(key) === stream) streams.delete(key)
      stream.controller.abort()
    }

    stream.subscribers.set(token, { handlers: options.handlers, finish })
    options.signal.addEventListener('abort', unsubscribe, { once: true })

    if (stream.readyCursor) {
      const cursor = stream.readyCursor
      queueMicrotask(() => {
        if (stream.subscribers.has(token)) {
          // `resumed: false` spelled out, not left to `undefined`.
          //
          // Every consumer reads `meta?.resumed`, so omitting it already meant
          // "not resumed" — the behaviour is unchanged, and it is the correct
          // behaviour: a subscriber joining a stream that was already running
          // missed whatever arrived before it joined, so it must reconcile.
          //
          // It is written out because the implicit form reads like an
          // oversight, and once it looks like one someone will "fix" it by
          // passing the live stream's `{ resumed: true }` — which would leave
          // late joiners permanently blind to anything they missed. The cost of
          // this being right is one reconcile per genuine mount; the cost of
          // getting it wrong is silent staleness.
          void Promise.resolve(options.handlers.onReady(cursor, { resumed: false }))
        }
      })
    }
  })
}
