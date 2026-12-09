import { QueryClient } from '@tanstack/react-query'

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30 * 1000,
      // Freshness is driven by command invalidation, project events, and
      // active-job polling. Merely returning to a tab must not replay every
      // mounted read or replace stable signed asset URLs.
      refetchOnWindowFocus: false,
      // Network blips and sleep/wake fire the browser 'online' event, which
      // would refetch every stale mounted query — the same burst as focus
      // refetch through a different door. Reconciliation after a gap is the
      // event stream's job: reconnect with Last-Event-ID, detect gaps via
      // aggregate revisions, and invalidate only the affected families.
      refetchOnReconnect: false,
      retry: false,
    },
  },
})

/** The app's read defaults, for a client made outside the app's provider. */
export const queryClientDefaults = queryClient.getDefaultOptions()
