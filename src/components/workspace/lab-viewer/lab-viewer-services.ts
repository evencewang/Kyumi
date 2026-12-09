import { ISSUES_SHORTCUT_GROUP } from '@kyumi-ai/cad-engine'
import type {
  CameraState, ConversionFailed, LoadRequest, PartialViewerServices, ViewerServices,
} from '@kyumi-ai/cad-engine'

import {
  appDialogOpen,
  appMenuOpen,
  isAppTextEntry,
  isViewerPassThroughKey,
} from '@/components/viewer-pass-through-keys'
import { toggleAppFullScreen } from '@/lib/app-full-screen'
import { initialsFor } from '@/lib/author-utils'

import type { CadBundleRead } from '@/features/cad-bundle'
import { NO_ACCESS_LINE } from '@/features/cad-viewer-geometry'

/**
 * The app's services for the lab viewer on the node viewer (card 4.1a; design D2 "Load", D5 "The read"). What the app
 * does not bring yet keeps the lab's own default through `withLabDefaults` (CC54): settings (4.2).
 * Full screen is the browser's, of the whole app (card 03a, KYU-230). Kept measurements (6.3b), the measuring service (6.2), annotations (7.3b) and, on the node viewer, the pins
 * (5.11) are the server's; the discard questions are the app's (5.11).
 */

/** The line of a failed server conversion (39 M3B, CC65). */
export const CONVERSION_FAILED_LINE = 'File processing failed.'

/** A failed server conversion, as `model.load` rejects with it (CC65): the module shows the failed frame and line. */
export function conversionFailed(): ConversionFailed {
  const error = new Error(CONVERSION_FAILED_LINE) as ConversionFailed
  error.conversionFailed = true
  return error
}

/** The lab's two lengths a file can start in (L46): the STEP header's unit name, as the converter reads it. */
export function loadUnitsFor(lengthUnit: string | null): LoadRequest['units'] {
  const unit = lengthUnit?.trim().toLowerCase()
  if (!unit) return undefined
  if (unit === 'mm' || unit.startsWith('millimet')) return 'mm'
  if (unit === 'in' || unit === 'inch' || unit === 'inches') return 'in'
  return undefined
}

/** Where a bundle read leaves the viewer. */
export type BundleStep = 'preparing' | 'load'

/**
 * A ready bundle (and a stale one still serving its display) loads; a failed or unsupported one loads too, so the
 * module draws its failed line from the rejection; one converting shows Preparing.
 */
export function bundleStep(read: CadBundleRead): BundleStep {
  if (read.status === 'preparing') return 'preparing'
  if (read.status === 'stale' && !read.display) return 'preparing'
  return 'load'
}

/**
 * The display answer of one bundle read: the signed link's Response, handed to the module as it comes, as the lab's
 * own model service does (the module's `readDisplayResponse` decodes raw gzip, 2.30, and reads an error answer). A
 * failed conversion rejects with `conversionFailed` (CC65). A read with no display (never reached from `bundleStep`:
 * STEP only at upload, D2 "Load") rejects with the service's own words or its status, which the module shows as
 * "Could not load part: {error}".
 */
export async function displayResponseFor(
  read: CadBundleRead,
  signal: AbortSignal | undefined,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<Response> {
  if (read.status === 'failed') throw conversionFailed()
  if (!read.display) throw new Error(read.error?.message || read.status)
  return fetchImpl(read.display.url, { signal })
}

/**
 * The view display's answer of one bundle read (open-cad-view-before-index design Decision 2): the view link's
 * Response, handed to the module as the display's is. A read that offers no view (the build became ready, failed or was
 * queued again since) rejects with the service's own words or its status.
 */
export async function viewResponseFor(
  read: CadBundleRead,
  signal: AbortSignal | undefined,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<Response> {
  if (!read.view) throw new Error(read.error?.message || read.status)
  return fetchImpl(read.view.url, { signal })
}

/** The line for a display link the object store refused with no JSON answer (an XML or HTML error page). */
export function displayRefusedLine(status: number): string {
  return `The 3D file could not be downloaded (HTTP ${status}).` // PK3 provisional
}

function jsonAnswer(response: Response) {
  return /json/i.test(response.headers.get('content-type') ?? '')
}

/**
 * A bundle read refused because the person may no longer read the file: 403, or 404 `resource_not_found` (another
 * organisation's file version, or one taken away), judged as the measuring service judges it (6.2). The load then
 * rejects with 39 M3B's "You no longer have access to this file.", which the module reads alone in yellow (5.12; 58.10
 * A, D11, 5.12a review fix 2): on a first read, on the re-read for a fresh display link, and on the re-read after a
 * refused Retry (a Retry's own 403 proves nothing: a reader is refused too, so only the read that follows counts). Any
 * other failure keeps its words ("Could not load part: {error}"). The status and code stay on the error.
 */
export function accessLostError(error: unknown): Error | null {
  if (!(error instanceof Error)) return null
  const { status, code } = error as Error & { status?: unknown; code?: unknown }
  const gone = status === 404 && typeof code === 'string' && code.toLowerCase() === 'resource_not_found'
  if (status !== 403 && !gone) return null
  return Object.assign(new Error(NO_ACCESS_LINE, { cause: error }), { status, code })
}

/** The load's rejection for a failed bundle read: the access line for a lost access, else the read's own error. */
function readRefusal(error: unknown): unknown {
  return accessLostError(error) ?? error
}

/**
 * The engine's `LoadRequest.deviation` for a read (use-measured-pick-window design Decision 4): a fetch of the read's
 * deviation sidecar link with the engine's signal, or null when the read links none. Only the fetch goes to the engine
 * (never the link or a parsed body): the engine owns the size limit and every check. No fresh-link retry: a refused
 * sidecar leaves the floors for that load, and the next load reads a fresh link.
 */
export function deviationFor(
  read: CadBundleRead | null,
  fetchImpl?: typeof fetch,
): NonNullable<LoadRequest['deviation']> | null {
  const url = read?.deviation?.url
  if (!url) return null
  return { fetch: (signal?: AbortSignal) => (fetchImpl ?? globalThis.fetch)(url, { signal }) }
}

/**
 * D2's request for one file version. `fetch` answers from the read that chose to load (no second request). A display
 * link the store refuses (an expired signature, say) is read once more for a fresh link; a refusal with no JSON
 * answer then becomes a clean line rather than a parser message. `retry` is a writer's Retry of a failed conversion
 * (3.7, CC65, CC71); the module's "Could not load part" line has none (CC65). `deviation` hands the read's deviation
 * sidecar to the engine (`deviationFor`).
 *
 * `view` (open-cad-view-before-index design Decision 2) asks for the read's view display instead: `indexing: true`, so
 * the engine shows the model as a view; the same one fresh-link read (a fresh answer that offers no view rejects); no
 * deviation sidecar (the attach takes its own); and the answer's `units` as for any load, so an inch file's view opens
 * in inches.
 */
export function loadRequestFor(options: {
  fileName: string
  /** The read that chose to load, or the error a first read ended in (the module shows it on its line). */
  read: CadBundleRead | Error
  readBundle: (signal?: AbortSignal) => Promise<CadBundleRead>
  fetchImpl?: typeof fetch
  retry?: () => Promise<void>
  /** The camera to open the model in (card 5.11c; 2.56's `LoadRequest.camera`): the one the person left it in. */
  camera?: CameraState | null
  /** True: the request loads the read's view display, as a model whose index is not ready (`LoadRequest.indexing`). */
  view?: boolean
}): LoadRequest {
  const read = options.read instanceof Error ? null : options.read
  const responseFor = options.view ? viewResponseFor : displayResponseFor
  return {
    name: options.fileName,
    bundleId: read?.bundleDigest ?? '',
    units: loadUnitsFor(read?.lengthUnit ?? null),
    ...(options.retry ? { retry: options.retry } : {}),
    ...(options.camera ? { camera: options.camera } : {}),
    deviation: options.view ? null : deviationFor(read, options.fetchImpl),
    ...(options.view ? { indexing: true } : {}),
    async fetch(signal?: AbortSignal) {
      if (options.read instanceof Error) throw readRefusal(options.read)
      let response = await responseFor(options.read, signal, options.fetchImpl)
      if (response.ok) return response
      let fresh: CadBundleRead
      try {
        fresh = await options.readBundle(signal)
      } catch (error) {
        throw readRefusal(error)
      }
      response = await responseFor(fresh, signal, options.fetchImpl)
      if (response.ok || jsonAnswer(response)) return response
      throw new Error(displayRefusedLine(response.status))
    },
  }
}

/** The app's theme: the `dark` class the app puts on `<html>` (14.4); the module never writes it. */
export function documentTheme(doc: Document = document): {
  current(): 'light' | 'dark'
  subscribe(fn: (theme: 'light' | 'dark') => void): () => void
} {
  const current = () => (doc.documentElement.classList.contains('dark') ? 'dark' as const : 'light' as const)
  return {
    current,
    subscribe(fn) {
      let last = current()
      const observer = new MutationObserver(() => {
        const next = current()
        if (next === last) return
        last = next
        fn(next)
      })
      observer.observe(doc.documentElement, { attributes: true, attributeFilter: ['class'] })
      return () => observer.disconnect()
    },
  }
}

/** The platform's command key, as the pass-through list reads chords (R2-3A). */
export function isMacPlatform(nav: Navigator | undefined = globalThis.navigator): boolean {
  const platform = (nav as Navigator & { userAgentData?: { platform?: string } } | undefined)?.userAgentData?.platform
    ?? nav?.platform ?? ''
  return /mac|iphone|ipad/i.test(platform)
}

/**
 * Who a key belongs to on a 3D screen (card 4.5b; 19.1B, R2-3A, 25.8C, 17.3A). `none`: the viewer is hidden under 2D,
 * the key is typed into a field or passes through to the app and the browser (Cmd+K, a browser or system chord), or
 * an app dialog is open. `panel`: focus is in the side card, the app's Issue content, where every lab key still works
 * and a focused radio (the bucket tabs) keeps its arrows (CC61; 4.5a review). Everything else is the viewer's. Escape
 * follows the same answer; a host that takes Escape itself through `commands.escape()` stops the event (CC61).
 */
export function hostKeyScope(
  event: Pick<KeyboardEvent, 'target'> & Partial<Pick<KeyboardEvent, 'key' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>>,
  { hidden = false, isMac = isMacPlatform(), doc = document }: { hidden?: boolean; isMac?: boolean; doc?: Document } = {},
): 'viewer' | 'panel' | 'none' {
  if (hidden) return 'none'
  // Typing in the app's own fields; a field of the lab's keeps its keys through the lab (its GD&T bar's Escape).
  if (isAppTextEntry(event.target)) return 'none'
  if (isViewerPassThroughKey({
    key: event.key ?? '', altKey: Boolean(event.altKey), ctrlKey: Boolean(event.ctrlKey),
    metaKey: Boolean(event.metaKey), shiftKey: Boolean(event.shiftKey), target: null,
  }, { isMac })) return 'none'
  if (appDialogOpen(doc) || appMenuOpen(doc)) return 'none'
  if (event.target instanceof Element && event.target.closest('#side-card')) return 'panel'
  return 'viewer'
}

export interface HostServicesInput {
  user: { id: string; name: string }
  test: boolean
  /** The lab's mode word for the header's status spot (card 4.1b writes it; 39 F1A, CC14). */
  onModeWord?: (word: string) => void
  /** Kept measurements and Measure History on the server (6.3b, `host-measurements.ts`). */
  measurements?: ViewerServices['measurements']
  /** The app's measuring route for the shown file version (6.2, `@/features/cad-viewer-geometry`). */
  geometry?: ViewerServices['geometry']
  /** GD&T and the other annotations on the server (7.3b, `host-annotations.ts`). */
  annotations?: ViewerServices['annotations']
  /** The server's pins (5.11, `host-pins.ts`); without them the pins stay in memory (the app's own objects). */
  pins?: ViewerServices['pins']
  /**
   * The app's discard questions (C8): the New issue form's for a pin draft, the page's confirm for a spot move and an
   * open GD&T bar (5.3, 5.11 carry 7, PK12 A). Without it the work is kept (CC54).
   */
  askDiscard?: ViewerServices['host']['askDiscard']
  /**
   * Enter over the viewer with the lab's pin draft open (2.48, batch-1 R1 10A, call 16): the New issue form's Publish
   * (5.14). Left out, the host has no `submitDraft` and the lab's Enter does nothing there.
   */
  submitDraft?: () => void
  /**
   * Whether the person may edit this file (card 01a, KYU-275): the project's `files.write`, read live so a permission that
   * arrives later counts. False greys the viewer's delete and edit controls for callouts and drawings. Left out, the
   * host has no `canEdit` and the viewer treats the file as editable.
   */
  canEdit?: () => boolean
  canCreateIssue?: () => boolean
  /** Kept and hidden under 2D (4.6): no key reaches the viewer (keyScope 'none'). */
  hidden?: () => boolean
}

/** PK12 A's question for an open GD&T bar, its title and body in PK12's own words (DECISIONS, PK12 A). */
export const GDT_DISCARD_QUESTION = {
  title: 'Discard this change?',
  description: 'Continue keeps the bar open. Discard closes it without saving.',
  confirmLabel: 'Discard',
  cancelLabel: 'Continue',
} as const

/** The services the app brings in 4.1a, over the lab's defaults. `load` fetches what the request says. */
export function hostServices(input: HostServicesInput): PartialViewerServices {
  return {
    model: {
      // The display answer as it comes: the module counts its bytes for the loading frame itself (2.16c, L29; Opus
      // interface L2), so the app no longer counts them too.
      load: (request, { signal }) => request.fetch(signal),
    },
    theme: documentTheme(),
    ...(input.measurements ? { measurements: input.measurements } : {}),
    ...(input.geometry ? { geometry: input.geometry } : {}),
    // The server's pins where the screen says whose they are (5.11). The only screen without them, the lab test page,
    // brings its own stand-ins (4.8b), so the memory-only stubs went at 2.19 (5.11 review).
    ...(input.pins ? { pins: input.pins } : {}),
    // 7.3b: the server's annotations when the host brings them; else memory-only ones, never the lab's (CC68).
    annotations: input.annotations ?? {
      save: async (item) => ({ ...item }),
      remove: async () => {},
    },
    host: {
      ...(input.submitDraft ? { submitDraft: input.submitDraft } : {}),
      ...(input.canEdit ? { canEdit: input.canEdit } : {}),
      ...(input.canCreateIssue ? { canCreateIssue: input.canCreateIssue } : {}),
      setMode: (word) => input.onModeWord?.(word),
      // The app's questions (C8; 5.3, PK12 A); a host that leaves them out keeps the work (CC54).
      askDiscard: input.askDiscard ?? (async () => false),
      user: () => ({ id: input.user.id, name: input.user.name, initials: initialsFor(input.user.name) }),
      keyScope: (event) => hostKeyScope(event, { hidden: input.hidden?.() ?? false }),
      // Card 03a (KYU-230): the View menu's Full screen and the viewer's chord toggle the browser's full screen of the app.
      toggleFullScreen: () => void toggleAppFullScreen(),
    },
    options: {
      labChrome: false,
      ownDiscardQuestion: false,
      ownPinForm: false,
      ownThemeRow: false,
      // The draft line names the New issue form's button: "…, then Publish" (2.65; 5.21 S2).
      pinSubmitWord: 'Publish',
      // The shortcuts sheet's "Issues and tasks" group (4.12a; 2.8d, 39 P3A, 56.3 A): the package's own rows, I, `]`, `[`
      // and C, listed last and out of "Pins and edit".
      extraShortcutGroups: [ISSUES_SHORTCUT_GROUP],
      phone: false,
      test: input.test,
    },
  }
}

/** The host's services with a test page's stand-ins over them, member by member (options and host merged too). */
export function overService(base: PartialViewerServices, over: PartialViewerServices | undefined): PartialViewerServices {
  if (!over) return base
  const merged: Record<string, unknown> = { ...base }
  for (const [name, members] of Object.entries(over)) {
    const own = (base as Record<string, unknown>)[name]
    merged[name] = own && typeof own === 'object' ? { ...own, ...members } : members
  }
  return merged as PartialViewerServices
}
