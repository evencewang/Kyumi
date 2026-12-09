import type { OpenRealtimeSocket } from './lib/presence-session'

/**
 * The browser WebSocket behind the session's socket port. The ticket travels as the second offered subprotocol,
 * never in the URL (add-live-presence D9).
 */
export const openBrowserRealtimeSocket: OpenRealtimeSocket = (url, protocols, handlers) => {
  const socket = new WebSocket(url, protocols)
  socket.onmessage = (event) => {
    if (typeof event.data === 'string') handlers.onMessage(event.data)
  }
  socket.onclose = (event) => handlers.onClose(event.code)
  return {
    send: (data) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(data)
    },
    close: (code, reason) => {
      if (socket.readyState === WebSocket.CLOSING || socket.readyState === WebSocket.CLOSED) return
      socket.onclose = null
      socket.onmessage = null
      socket.close(code, reason)
    },
  }
}
