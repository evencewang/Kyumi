import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState } from 'react'

import { useOptionalOrganization } from '@/features/org-context'
import { useAuth } from '@/hooks/use-auth'
import { rebuildQueueKey } from '@/hooks/use-rebuild-freshness'

import {
  fetchQueueRuntime,
  fetchQueueTabPageRuntime,
  QueueRuntimeError,
  type Queue,
  type QueueRow,
  type QueueTabKey,
} from './queue-runtime-client'

/**
 * The page's read, keyed inside the signed-in person's Queue family so the
 * freshness hook's `queue.changed.v1` branch refetches it (R157). It
 * subscribes to nothing of its own and never polls.
 *
 * The read waits for the active organisation, read optionally so the shell
 * renders without the provider (code 7): the route refuses a request without
 * one (400 ORG_CONTEXT_REQUIRED). The organisation sits at the end of the
 * key, so a switch reads again and the family's prefix still matches. The
 * page refetches on load, so nothing renamed reads stale.
 *
 * The Queue has two tabs, Waiting on me and I asked for: mentions live in
 * the Activity Inbox. A place kept from when it had three is read for the
 * two it still has.
 *
 * Paging is the first read plus whatever pages a tab has asked for since.
 * When the first pages are read again the appended pages are read again too,
 * page by page on the cursors the fresh read serves, so a person three pages
 * down is left where they are. A cursor the server refuses starts that tab
 * from the top, which is what R19 rules.
 */

const TAB_KEYS: readonly QueueTabKey[] = ['waiting_on_me', 'i_asked_for']

type Appended = {
  rows: QueueRow[]
  nextCursor: string | null
  /** How many pages this tab asked for, so a refetch can ask for as many. */
  pages: number
}

type AppendedPages = Record<QueueTabKey, Appended | null>

const NO_PAGES: AppendedPages = { waiting_on_me: null, i_asked_for: null }

type QueuePanelRestoration = {
  /** Number of pages loaded after the shared first page. */
  depth: number
  scroll: number
}

type QueueRestorationDescriptor = Record<QueueTabKey, QueuePanelRestoration>

type QueuePanelRestorationState = QueuePanelRestoration & {
  ready: boolean
  /** Changes only when the panel should apply `scroll` again. */
  version: number
}

type QueueRestorationState = {
  panels: Record<QueueTabKey, QueuePanelRestorationState>
  scope: string | null
}

const EMPTY_RESTORATION: QueueRestorationDescriptor = {
  waiting_on_me: { depth: 0, scroll: 0 },
  i_asked_for: { depth: 0, scroll: 0 },
}

const NO_LOADING = { waiting_on_me: false, i_asked_for: false }
const NO_IN_FLIGHT = { waiting_on_me: 0, i_asked_for: 0 }
const RESTORATION_STORE = 'kyumi.queue.restoration.v1'

function restorationScope(userId: string | undefined, organizationId: string | undefined) {
  if (!userId || !organizationId) return null
  return `${RESTORATION_STORE}:${encodeURIComponent(userId)}:${encodeURIComponent(organizationId)}`
}

function validRestoration(value: unknown): value is QueuePanelRestoration {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const item = value as Partial<QueuePanelRestoration>
  return Number.isInteger(item.depth) && (item.depth ?? -1) >= 0
    && typeof item.scroll === 'number' && Number.isFinite(item.scroll) && item.scroll >= 0
}

function readRestoration(scope: string | null): QueueRestorationDescriptor {
  if (scope === null) return EMPTY_RESTORATION
  try {
    const value: unknown = JSON.parse(window.sessionStorage.getItem(scope) ?? 'null')
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return EMPTY_RESTORATION
    const record = value as Partial<Record<QueueTabKey, unknown>>
    return {
      waiting_on_me: validRestoration(record.waiting_on_me)
        ? record.waiting_on_me : EMPTY_RESTORATION.waiting_on_me,
      i_asked_for: validRestoration(record.i_asked_for)
        ? record.i_asked_for : EMPTY_RESTORATION.i_asked_for,
    }
  } catch {
    return EMPTY_RESTORATION
  }
}

function writeRestoration(
  scope: string | null,
  tab: QueueTabKey,
  patch: Partial<QueuePanelRestoration>,
) {
  if (scope === null) return
  try {
    const current = readRestoration(scope)
    window.sessionStorage.setItem(scope, JSON.stringify({
      ...current,
      [tab]: { ...current[tab], ...patch },
    }))
  } catch { /* a place nobody can keep is no reason to break the page */ }
}

function restorationState(scope: string | null): QueueRestorationState {
  const stored = readRestoration(scope)
  return {
    scope,
    panels: {
      waiting_on_me: { ...stored.waiting_on_me, ready: false, version: 0 },
      i_asked_for: { ...stored.i_asked_for, ready: false, version: 0 },
    },
  }
}

export type QueueTabView = {
  rows: QueueRow[]
  nextCursor: string | null
}

export function useQueue() {
  const { user } = useAuth()
  const organization = useOptionalOrganization()
  const queryClient = useQueryClient()
  const userId = user?.id
  const organizationId = organization?.activeOrganization?.id
  const query = useQuery({
    queryKey: [...rebuildQueueKey(userId ?? ''), 'tabs', organizationId ?? ''],
    queryFn: ({ signal }) => fetchQueueRuntime(signal),
    enabled: Boolean(userId) && Boolean(organizationId),
    staleTime: 0,
  })
  const scope = restorationScope(userId, organizationId)

  const [appended, setAppended] = useState<AppendedPages>(NO_PAGES)
  const [loadingMore, setLoadingMore] = useState<Record<QueueTabKey, boolean>>(NO_LOADING)
  const [restoration, setRestoration] = useState<QueueRestorationState>(
    () => restorationState(scope),
  )
  const inFlight = useRef<Record<QueueTabKey, number>>({ ...NO_IN_FLIGHT })
  const failed = useRef(false)
  const served = query.data

  // The pages in hand, readable from the effect without making it run again.
  const held = useRef(appended)
  held.current = appended

  // Fresh first pages: the counter names which first read a page was asked
  // for, so a page still in flight when the first read is replaced lands on
  // nothing, and so does a rebuild the next read has already overtaken.
  const generation = useRef(0)
  const scopeRef = useRef(scope)
  const pendingRestoration = useRef(new Set<QueueTabKey>(TAB_KEYS))
  const wantedDepth = useRef<Record<QueueTabKey, number>>({
    waiting_on_me: restoration.panels.waiting_on_me.depth,
    i_asked_for: restoration.panels.i_asked_for.depth,
  })

  useEffect(() => {
    if (scopeRef.current === scope) return
    generation.current += 1
    scopeRef.current = scope
    const next = restorationState(scope)
    wantedDepth.current = {
      waiting_on_me: next.panels.waiting_on_me.depth,
      i_asked_for: next.panels.i_asked_for.depth,
    }
    pendingRestoration.current = new Set(TAB_KEYS)
    inFlight.current = { ...NO_IN_FLIGHT }
    held.current = NO_PAGES
    setAppended(NO_PAGES)
    setLoadingMore(NO_LOADING)
    setRestoration(next)
  }, [scope])

  const beginPageRead = useCallback((tab: QueueTabKey) => {
    inFlight.current[tab] += 1
    if (inFlight.current[tab] === 1) {
      setLoadingMore((current) => ({ ...current, [tab]: true }))
    }
  }, [])

  const endPageRead = useCallback((tab: QueueTabKey, requestScope: string | null) => {
    if (scopeRef.current !== requestScope) return
    inFlight.current[tab] = Math.max(0, inFlight.current[tab] - 1)
    if (inFlight.current[tab] === 0) {
      setLoadingMore((current) => ({ ...current, [tab]: false }))
    }
  }, [])

  const settleRestoration = useCallback((
    tab: QueueTabKey,
    patch?: Partial<QueuePanelRestoration>,
  ) => {
    pendingRestoration.current.delete(tab)
    wantedDepth.current[tab] = 0
    if (patch) writeRestoration(scope, tab, patch)
    setRestoration((current) => {
      if (current.scope !== scope) return current
      return {
        ...current,
        panels: {
          ...current.panels,
          [tab]: {
            ...current.panels[tab],
            ...patch,
            ready: true,
            version: current.panels[tab].version + 1,
          },
        },
      }
    })
  }, [scope])

  const restartPanels = useCallback((tabs: readonly QueueTabKey[]) => {
    for (const tab of tabs) {
      pendingRestoration.current.delete(tab)
      wantedDepth.current[tab] = 0
      writeRestoration(scope, tab, { depth: 0, scroll: 0 })
    }
    setRestoration((current) => {
      if (current.scope !== scope) return current
      const panels = { ...current.panels }
      for (const tab of tabs) {
        panels[tab] = {
          ...panels[tab],
          depth: 0,
          scroll: 0,
          ready: true,
          version: panels[tab].version + 1,
        }
      }
      return { ...current, panels }
    })
  }, [scope])

  useEffect(() => {
    generation.current += 1
    const asked = generation.current
    const requestScope = scope
    if (!served || !query.isFetchedAfterMount || requestScope === null) return
    if (query.isError) {
      for (const tab of [...pendingRestoration.current]) settleRestoration(tab)
      return
    }
    const plans = TAB_KEYS.map((tab) => {
      const restoring = pendingRestoration.current.has(tab)
      return {
        restoring,
        tab,
        wanted: restoring ? wantedDepth.current[tab] : (held.current[tab]?.pages ?? 0),
      }
    })
    // Each panel follows its own fresh cursor chain. Panels rebuild together,
    // while pages within one panel remain ordered by the cursor just served.
    void Promise.all(plans.map(async ({ restoring, tab, wanted }) => {
      if (wanted === 0) {
        if (restoring) settleRestoration(tab, { depth: 0 })
        return
      }
      beginPageRead(tab)
      try {
        const rebuilt = await rebuildTab(tab, served, wanted)
        if (generation.current !== asked || scopeRef.current !== requestScope) return
        if (rebuilt.kind === 'failed') {
          if (restoring) settleRestoration(tab)
          return
        }
        if (rebuilt.kind === 'refused') {
          setAppended((current) => ({ ...current, [tab]: null }))
          restartPanels([tab])
          return
        }
        const depth = rebuilt.appended?.pages ?? 0
        setAppended((current) => ({ ...current, [tab]: rebuilt.appended }))
        if (restoring) settleRestoration(tab, { depth })
        else writeRestoration(requestScope, tab, { depth })
      } finally {
        endPageRead(tab, requestScope)
      }
    }))
  }, [
    beginPageRead,
    endPageRead,
    query.isError,
    query.isFetchedAfterMount,
    restartPanels,
    scope,
    served,
    settleRestoration,
  ])

  // Retry reads the whole family, so the rail's badge comes back with the
  // rows rather than staying hidden on its own failed read.
  const retry = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: rebuildQueueKey(userId ?? '') })
  }, [queryClient, userId])

  const refetch = query.refetch
  const loadMore = useCallback(async (tab: QueueTabKey) => {
    if (scopeRef.current !== scope
      || inFlight.current[tab] > 0
      || pendingRestoration.current.has(tab)) return
    const cursor = cursorFor(tab, served, held.current)
    if (cursor === null) return
    const requestScope = scope
    const asked = generation.current
    beginPageRead(tab)
    try {
      const page = await fetchQueueTabPageRuntime(tab, cursor)
      // The first read was replaced while this page was out: drop it rather
      // than append old rows under new ones.
      if (generation.current !== asked || scopeRef.current !== requestScope) return
      const current = held.current[tab]
      const next: Appended = {
        rows: mergeRows(current?.rows ?? [], page.rows),
        nextCursor: page.nextCursor,
        pages: (current?.pages ?? 0) + 1,
      }
      setAppended((pages) => ({ ...pages, [tab]: next }))
      writeRestoration(requestScope, tab, { depth: next.pages })
    } catch (error) {
      // A request from the person or organisation just left cannot restart
      // the current scope when its old cursor eventually refuses.
      if (generation.current !== asked || scopeRef.current !== requestScope) return
      // A cursor the server will not read starts the tab again from the top,
      // with nothing said on screen (R19).
      if (error instanceof QueueRuntimeError && error.code === 'validation_error') {
        held.current = NO_PAGES
        setAppended(NO_PAGES)
        restartPanels(TAB_KEYS)
        await refetch()
        return
      }
      // Any other failed page read is quiet: the cursor stays where it is and
      // the same "Show more" retries (principle 13).
    } finally {
      endPageRead(tab, requestScope)
    }
  }, [beginPageRead, endPageRead, refetch, restartPanels, scope, served])

  const rememberScroll = useCallback((tab: QueueTabKey, scroll: number) => {
    if (scopeRef.current !== scope) return
    writeRestoration(scope, tab, { scroll })
  }, [scope])

  // React Query clears the error the moment a retry starts, so a page with
  // nothing to show would fall back to skeletons under the button that was
  // just pressed. The failure is latched until a read answers, so the error
  // page stays standing and the Retry shows itself working (smoothness 18).
  if (query.isError) failed.current = true
  if (served !== undefined) failed.current = false

  // A scope switch can render before its reset effect. Never combine rows or
  // restoration state from the previous person/organisation with the new read.
  const activePages = restoration.scope === scope ? appended : NO_PAGES
  const activeRestoration = restoration.scope === scope ? restoration : restorationState(scope)
  const restoringMore = {
    waiting_on_me: loadingMore.waiting_on_me || !activeRestoration.panels.waiting_on_me.ready,
    i_asked_for: loadingMore.i_asked_for || !activeRestoration.panels.i_asked_for.ready,
  }

  return {
    counts: served?.counts ?? null,
    isError: query.isError || (failed.current && query.isPending),
    // A retry is out: the page reads as loading again while it runs.
    isFetching: query.isFetching,
    isPending: query.isPending,
    loadingMore: restoringMore,
    loadMore,
    rememberScroll,
    restoration: activeRestoration,
    retry,
    tabs: {
      waiting_on_me: tabView('waiting_on_me', served, activePages),
      i_asked_for: tabView('i_asked_for', served, activePages),
    },
  }
}

type Served = Queue | undefined

type RebuiltTab =
  | { kind: 'rebuilt'; appended: Appended | null }
  | { kind: 'refused' }
  | { kind: 'failed' }

/** One panel's appended depth rebuilt only from the fresh cursor chain. */
async function rebuildTab(
  tab: QueueTabKey,
  served: Served,
  pages: number,
): Promise<RebuiltTab> {
  let cursor = firstPage(tab, served)?.nextCursor ?? null
  const rows: QueueRow[] = []
  let read = 0
  while (read < pages && cursor !== null) {
    try {
      const page = await fetchQueueTabPageRuntime(tab, cursor)
      rows.push(...page.rows)
      cursor = page.nextCursor
      read += 1
    } catch (error) {
      if (error instanceof QueueRuntimeError && error.code === 'validation_error') {
        return { kind: 'refused' }
      }
      return { kind: 'failed' }
    }
  }
  if (read === 0) return { kind: 'rebuilt', appended: null }
  return { kind: 'rebuilt', appended: { rows, nextCursor: cursor, pages: read } }
}

function firstPage(tab: QueueTabKey, served: Served) {
  if (!served) return null
  return tab === 'waiting_on_me' ? served.waitingOnMe : served.iAskedFor
}

function cursorFor(tab: QueueTabKey, served: Served, appended: AppendedPages): string | null {
  const last = appended[tab]
  if (last) return last.nextCursor
  return firstPage(tab, served)?.nextCursor ?? null
}

function tabView(tab: QueueTabKey, served: Served, appended: AppendedPages): QueueTabView {
  const first = firstPage(tab, served)
  return {
    rows: mergeRows(first?.rows ?? [], appended[tab]?.rows ?? []),
    nextCursor: cursorFor(tab, served, appended),
  }
}

function mergeRows(...groups: readonly QueueRow[][]): QueueRow[] {
  const known = new Set<string>()
  return groups.flatMap((rows) => rows.filter((row) => {
    if (known.has(row.id)) return false
    known.add(row.id)
    return true
  }))
}
