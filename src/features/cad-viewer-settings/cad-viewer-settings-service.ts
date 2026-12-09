import type { CommandTransport, DomainEventEnvelopeV1 } from '@/features/_shared'
import { prefetchCadOrientation } from '@/features/cad-orientation'

import {
  CAD_VIEWER_CLEARABLE_FILE_KEYS,
  CAD_VIEWER_CLEARABLE_PERSON_KEYS,
  CAD_VIEWER_FILE_KEYS,
  CAD_VIEWER_PERSON_KEYS,
  CAD_VIEWER_SETTINGS_READ_TIMEOUT_MS,
  fetchCadViewerFileSettings,
  fetchCadViewerPersonSettings,
  filePatchToWire,
  patchCadViewerFileSettings,
  patchCadViewerPersonSettings,
  personPatchToWire,
  type CadViewerFileSettings,
  type CadViewerPersonSettings,
  MODEL_COLOUR_ORIGINAL,
} from './cad-viewer-settings-runtime-client'

// cad-lab-port-v2 card 4.2 (27.7A, R4-5A, 21.6B, D9): the viewer's settings service (the contract's
// `services.settings`). Settings load once, before the viewer is made, so the first frame already has the
// person's mouse preset; the service then answers synchronously from memory. A patch applies at once and
// saves in the background, the fields it names only (the viewer saves one field at a time, 2.25 handover);
// every other tab of the same person in this browser gets it at once (BroadcastChannel), and the organisation
// stream's `cad_viewer_settings.changed.v1` brings changes made in another browser. A change from elsewhere is
// handed to the host's listener, which applies it quietly through `commands.settings.apply` / `applyFile`
// (CC57); it is never saved back.

export const CAD_VIEWER_SETTINGS_EVENT = 'cad_viewer_settings.changed.v1'
const CHANNEL_PREFIX = 'kyumi:cad-viewer-settings:v1:'

export interface CadViewerSettingsLoad {
  person: CadViewerPersonSettings
  file: CadViewerFileSettings
  /** What could not be read; the viewer then starts from the lab's defaults for that part. */
  errors: unknown[]
}

/** How long a prefetched settings read waits for the viewer that asked for it (open-importing-projects D6). */
const PREFETCH_LIFE_MS = 10_000

interface Prefetched {
  userId: string
  fileVersionId: string
  transport: CommandTransport | undefined
  startedAt: number
  load: Promise<CadViewerSettingsLoad>
}

let prefetched: Prefetched | null = null

/**
 * The viewer's settings read, started with the viewer's code (open-importing-projects design D6): the 3D slot asks for
 * it as an open starts, and the viewer's own load (`loadCadViewerSettings` with the same person, file and transport:
 * the app's own on both sides) takes it instead of reading again, within 10 s. The file revision's orientation is read
 * with it (view-cube-axes G2b, design.md 2 "Loading"; `loadCadOrientation` takes it the same way).
 */
export function prefetchCadViewerSettings(
  { userId, fileVersionId, transport }: { userId: string; fileVersionId: string; transport?: CommandTransport },
): void {
  const now = Date.now()
  const held = prefetched && prefetched.userId === userId && prefetched.fileVersionId === fileVersionId
    && prefetched.transport === transport && now - prefetched.startedAt < PREFETCH_LIFE_MS
  if (!held) prefetched = { userId, fileVersionId, transport, startedAt: now, load: readCadViewerSettings({ fileVersionId, transport }) }
  prefetchCadOrientation({ userId, fileVersionId, transport })
}

/**
 * The held prefetch for this person, file and transport while it is fresh. It stays held until a load has used it, so
 * a load that ends while it waits (StrictMode's first effect) leaves it for the next.
 */
function prefetchedFor(
  userId: string,
  fileVersionId: string,
  transport: CommandTransport | undefined,
): Promise<CadViewerSettingsLoad> | null {
  const held = prefetched
  if (!held || held.userId !== userId || held.fileVersionId !== fileVersionId || held.transport !== transport) return null
  if (Date.now() - held.startedAt < PREFETCH_LIFE_MS) return held.load
  prefetched = null
  return null
}

/** Both reads at once. A read that fails leaves its part empty (the lab's defaults) and is reported, so the
 * viewer still opens; an abort rejects. With `userId`, a prefetch of the same person's and file's settings, made with
 * the same transport, is taken instead of reading again. */
export async function loadCadViewerSettings({
  fileVersionId,
  signal,
  transport,
  userId,
}: {
  fileVersionId: string | null
  signal?: AbortSignal
  transport?: CommandTransport
  userId?: string | null
}): Promise<CadViewerSettingsLoad> {
  const held = userId && fileVersionId ? prefetchedFor(userId, fileVersionId, transport) : null
  if (held) {
    // Bounded like the reads themselves (CC93), so a closed viewer waits at most that long.
    const load = await held
    signal?.throwIfAborted()
    // Used once: the next load (another open of this file) reads afresh.
    if (prefetched?.load === held) prefetched = null
    return load
  }
  return readCadViewerSettings({ fileVersionId, signal, transport })
}

async function readCadViewerSettings({
  fileVersionId,
  signal,
  transport,
}: {
  fileVersionId: string | null
  signal?: AbortSignal
  transport?: CommandTransport
}): Promise<CadViewerSettingsLoad> {
  // A read that never answers opens on the lab's defaults after CC93's bound, never a blank stage for the transport's 15 s.
  const bounded = { timeoutMs: CAD_VIEWER_SETTINGS_READ_TIMEOUT_MS }
  const [person, file] = await Promise.allSettled([
    fetchCadViewerPersonSettings(signal, transport, bounded),
    fileVersionId ? fetchCadViewerFileSettings(fileVersionId, signal, transport, bounded) : Promise.resolve({}),
  ])
  signal?.throwIfAborted()
  const errors = [person, file].filter((result) => result.status === 'rejected').map((result) => result.reason)
  return {
    person: person.status === 'fulfilled' ? person.value : {},
    file: file.status === 'fulfilled' ? file.value : {},
    errors,
  }
}

export type CadViewerSettingsChange =
  | { scope: 'person'; fields: CadViewerPersonSettings }
  | { scope: 'file'; fileVersionId: string; fields: CadViewerFileSettings }

interface ChannelMessage {
  source: string
  change: CadViewerSettingsChange
}

interface ChannelLike {
  postMessage(message: ChannelMessage): void
  addEventListener(type: 'message', listener: (event: MessageEvent<ChannelMessage>) => void): void
  close(): void
}

export interface CadViewerSettingsServiceOptions {
  /** The loaded settings (loadCadViewerSettings). */
  initial: Pick<CadViewerSettingsLoad, 'person' | 'file'>
  userId: string
  fileVersionId: string | null
  transport?: CommandTransport
  /** Same-browser sync; defaults to a BroadcastChannel named for the person. Null turns it off. */
  channel?: ChannelLike | null
  /** A change made elsewhere (another tab, another browser): the host applies it quietly (CC57). */
  onRemoteChange?: (change: CadViewerSettingsChange) => void
  /**
   * A background save failed, or a field could not be saved (a null the API cannot keep): `save` is true for those two,
   * which the host says with L5's line (5.12); a failed read or a failed tab message has none.
   */
  onError?: (error: unknown, detail: { scope: 'person' | 'file'; fields: string[]; save?: true }) => void
}

export interface CadViewerSettingsService {
  /** `services.settings`: synchronous, from memory. */
  settings: {
    person(): CadViewerPersonSettings
    file(): CadViewerFileSettings
    patch(fields: CadViewerPersonSettings): void
    patchFile(fields: CadViewerFileSettings): void
  }
  /** Another file version in the same viewer: its Display and density, read and kept; the next model loads
   * with them. Resolves with what was read (empty when the read fails, which is reported). */
  openFile(fileVersionId: string, signal?: AbortSignal): Promise<CadViewerFileSettings>
  /** The file version the file settings are for. */
  readonly fileVersionId: string | null
  /** The organisation stream's event: another browser changed this person's settings. */
  handleDomainEvent(event: DomainEventEnvelopeV1): Promise<void>
  /** Reads both scopes again and hands over what differs (the stream's resync after a gap in its history). */
  reconcile(): Promise<void>
  /** Resolves when every save sent so far has settled. */
  flush(): Promise<void>
  dispose(): void
}

const channelFor = (userId: string): ChannelLike | null => {
  const Channel = globalThis.BroadcastChannel
  return typeof Channel === 'function' ? (new Channel(`${CHANNEL_PREFIX}${userId}`) as unknown as ChannelLike) : null
}

const tabId = () => (globalThis.crypto?.randomUUID?.() ?? `tab-${Math.random().toString(36).slice(2)}`)

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** The viewer's patch (already the package's type) less any key the API does not keep. */
function knownFields<T extends object>(fields: T | undefined, keys: readonly string[]): Partial<T> {
  return Object.fromEntries(Object.entries(fields ?? {}).filter(([key]) => keys.includes(key))) as Partial<T>
}

export function createCadViewerSettingsService({
  initial,
  userId,
  fileVersionId: initialFileVersionId,
  transport,
  channel = channelFor(userId),
  onRemoteChange,
  onError,
}: CadViewerSettingsServiceOptions): CadViewerSettingsService {
  let fileVersionId = initialFileVersionId
  let person: CadViewerPersonSettings = { ...initial.person }
  let file: CadViewerFileSettings = { ...initial.file }
  let disposed = false
  const source = tabId()
  // Saves go one after another per scope, so the server keeps the last value a person chose.
  let personQueue: Promise<void> = Promise.resolve()
  let fileQueue: Promise<void> = Promise.resolve()
  // Fields with a save in flight: a refetch from the stream must not put back an older value.
  // File marks are keyed by file version and field, so an old file's save that ends after a switch never clears the new
  // file's mark for the same field.
  const pending = { person: new Map<string, number>(), file: new Map<string, number>() }
  const fileMark = (id: string, key: string) => `${id}\u0000${key}`
  const mark = (scope: 'person' | 'file', keys: string[], by: number) => {
    for (const key of keys) pending[scope].set(key, (pending[scope].get(key) ?? 0) + by)
    for (const key of keys) if ((pending[scope].get(key) ?? 0) <= 0) pending[scope].delete(key)
  }
  const report = (error: unknown, scope: 'person' | 'file', fields: string[], save = false) => {
    if (onError) onError(error, { scope, fields, ...(save ? { save: true as const } : {}) })
    else (globalThis.reportError ?? console.error)(error)
  }
  const notify = (change: CadViewerSettingsChange) => {
    if (disposed || !onRemoteChange) return
    try { onRemoteChange(change) } catch (error) { (globalThis.reportError ?? console.error)(error) }
  }

  const onMessage = (event: MessageEvent<ChannelMessage>) => {
    const message = event.data
    if (disposed || !message || message.source === source) return
    const { change } = message
    if (change.scope === 'person') {
      person = { ...person, ...change.fields }
      notify(change)
    } else if (change.fileVersionId === fileVersionId) {
      file = { ...file, ...change.fields }
      notify(change)
    }
  }
  channel?.addEventListener('message', onMessage)
  const tell = (change: CadViewerSettingsChange) => {
    try { channel?.postMessage({ source, change }) } catch (error) { report(error, change.scope, Object.keys(change.fields)) }
  }

  const settings: CadViewerSettingsService['settings'] = {
    person: () => ({ ...person }),
    file: () => ({ ...file }),
    patch(fields) {
      if (disposed) return
      const known = knownFields(fields, CAD_VIEWER_PERSON_KEYS)
      if (!Object.keys(known).length) return
      person = { ...person, ...known }
      tell({ scope: 'person', fields: known })
      const { wire, dropped } = personPatchToWire(known)
      if (dropped.length) report(new Error(`Not saved: the settings service keeps no empty value (${dropped.join(', ')}).`), 'person', dropped, true)
      const keys = Object.keys(wire)
      if (!keys.length) return
      mark('person', keys, 1)
      personQueue = personQueue.then(() => patchCadViewerPersonSettings(wire, transport))
        .then(() => undefined, (error) => report(error, 'person', keys, true))
        .finally(() => mark('person', keys, -1))
    },
    patchFile(fields) {
      if (disposed || !fileVersionId) return
      const id = fileVersionId
      const known = knownFields(fields, CAD_VIEWER_FILE_KEYS)
      if (!Object.keys(known).length) return
      file = { ...file, ...known }
      tell({ scope: 'file', fileVersionId: id, fields: known })
      const { wire, dropped } = filePatchToWire(known)
      if (dropped.length) report(new Error(`Not saved: the settings service keeps no empty value (${dropped.join(', ')}).`), 'file', dropped, true)
      const keys = Object.keys(wire)
      if (!keys.length) return
      const marks = keys.map((key) => fileMark(id, key))
      mark('file', marks, 1)
      fileQueue = fileQueue.then(() => patchCadViewerFileSettings(id, wire, transport))
        .then(() => undefined, (error) => report(error, 'file', keys, true))
        .finally(() => mark('file', marks, -1))
    },
  }

  // Another browser's change: read the scope again and hand over only what differs (so this tab's own saves,
  // which come back on the same stream, change nothing). Fields with a save in flight here keep this tab's value.
  // What another browser changed: every field of the fresh read that differs, and a clearable field this tab still
  // holds that the fresh read left out (a null cleared it, 3.10b, 3.10c), as null. A field with a save in flight here
  // keeps this tab's value.
  const changesFrom = <T extends object>(
    heldFields: T, freshFields: T, clearable: readonly string[], inFlight: (key: string) => boolean,
  ): Partial<T> => {
    const held: Record<string, unknown> = Object.fromEntries(Object.entries(heldFields))
    const fresh: Record<string, unknown> = Object.fromEntries(Object.entries(freshFields))
    const changed: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(fresh)) if (!inFlight(key) && !same(held[key], value)) changed[key] = value
    for (const key of clearable) {
      if (key in fresh || inFlight(key)) continue
      if (held[key] !== undefined && held[key] !== null && !(key === 'modelColour' && held[key] === MODEL_COLOUR_ORIGINAL)) changed[key] = null
    }
    // Only the clearable fields take null, and each of them allows it (PersonSettings.lineColour, FileSettings.modelColour
    // and density); every other value is the fresh read's, already checked in the runtime client.
    return changed as Partial<T>
  }

  // Another browser's change: read the scope again and hand over only what differs (so this tab's own saves,
  // which come back on the same stream, change nothing).
  async function handleDomainEvent(event: DomainEventEnvelopeV1): Promise<void> {
    if (disposed || event.event_type !== CAD_VIEWER_SETTINGS_EVENT) return
    if (event.subject_user_id && event.subject_user_id !== userId) return
    const scope = event.payload?.scope
    try {
      if (scope === 'person') {
        const fresh = await fetchCadViewerPersonSettings(undefined, transport)
        if (disposed) return
        const changed = changesFrom(person, fresh, CAD_VIEWER_CLEARABLE_PERSON_KEYS, (key) => pending.person.has(key))
        if (!Object.keys(changed).length) return
        person = { ...person, ...changed }
        notify({ scope: 'person', fields: changed })
      } else if (scope === 'file' && fileVersionId && event.payload?.file_version_id === fileVersionId) {
        const id = fileVersionId
        const fresh = await fetchCadViewerFileSettings(id, undefined, transport)
        if (disposed || id !== fileVersionId) return
        const changed = changesFrom(file, fresh, CAD_VIEWER_CLEARABLE_FILE_KEYS, (key) => pending.file.has(fileMark(id, key)))
        if (!Object.keys(changed).length) return
        file = { ...file, ...changed }
        notify({ scope: 'file', fileVersionId: id, fields: changed })
      }
    } catch (error) {
      report(error, scope === 'file' ? 'file' : 'person', [])
    }
  }

  async function openFile(id: string, signal?: AbortSignal): Promise<CadViewerFileSettings> {
    if (id === fileVersionId) return { ...file }
    let read: CadViewerFileSettings = {}
    try {
      read = await fetchCadViewerFileSettings(id, signal, transport, { timeoutMs: CAD_VIEWER_SETTINGS_READ_TIMEOUT_MS })
    } catch (error) {
      signal?.throwIfAborted()
      report(error, 'file', [])
    }
    signal?.throwIfAborted()
    fileVersionId = id
    file = { ...read }
    return { ...file }
  }

  const reconcile = async () => {
    const as = (scope: 'person' | 'file') => ({ event_type: CAD_VIEWER_SETTINGS_EVENT, subject_user_id: userId,
      payload: { scope, file_version_id: fileVersionId } }) as unknown as DomainEventEnvelopeV1
    await handleDomainEvent(as('person'))
    if (fileVersionId) await handleDomainEvent(as('file'))
  }

  return {
    settings,
    openFile,
    get fileVersionId() { return fileVersionId },
    reconcile,
    handleDomainEvent,
    flush: async () => { await Promise.all([personQueue, fileQueue]) },
    dispose() {
      if (disposed) return
      disposed = true
      try { channel?.close() } catch { /* already closed */ }
    },
  }
}
