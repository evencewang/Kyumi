/**
 * The app's annotations service for the lab viewer (card 7.3b; design D8, 28.3A, 29.3A, R3-10A, PK6 A, PK12 A).
 * GD&T frames, datums, texts, surface finishes and welds live on the server per file version (7.3), shared with
 * everyone who may read the file; anyone who may write it edits them. The host passes this service (CC68, CC69), so
 * the lab keeps them in memory only, never in the browser.
 *
 * One service per file version. `start` reads its items and listens; `show` draws them in the viewer once that file
 * version's model is on screen (the host decides, 7.3b review fix 1), and from then on draws every change.
 * - save and remove: through 7.3's routes; the last save wins, except an undo step, which names the version it
 *   reverts and is refused when someone else saved since: the item is read again and drawn as it now is, and the step
 *   is dropped with a `Stale` naming them (18.3A, R2-7A, 39 M5A);
 * - another person's save arrives on the event stream: the item is read again and drawn as they left it with their
 *   name, `upsert(item, {changedBy})`, so the lab's own line says who changed it (4.12a; 2.10a, R3-10A, W16, W17); a
 *   package that cannot say it leaves the notice to the host's lane (`onNotice`); their removal takes it away.
 * Who changed an item is the stream's actor (CC96), never `addedBy`, which stays the person who first added it.
 */
import type { AnnotationView, Stale, Viewer, ViewerEvents, ViewerServices } from '@kyumi-ai/cad-engine'

import { initialsFor } from '@/lib/author-utils'

import type { CadAnnotationWire, CadAnnotationsRuntime } from './annotations-runtime-client'

/**
 * The refresh notice after another person's save (R3-10A); one line for every kind. The lab's line says the same words
 * from `changedBy` (W16, W17, approved as drawn, 59.8); the app says them only where the package cannot (4.12a).
 */
export const refreshNotice = (name: string) => `${name} changed this GD&T. It now shows their version.` // PK3 provisional

/** The name the notice and the undo line use when nobody can be named. */
export const UNKNOWN_NAME = 'Someone' // PK3 provisional (as 5.1's unknown mover)

export interface CadAnnotationsServiceOptions {
  runtime: CadAnnotationsRuntime
  /** The signed-in person: their own saves heard back on the stream are not another person's. */
  actorId: string
  /** A person's name by user id (the organisation's members); null when unknown. */
  nameOf?: (userId: string) => string | null | Promise<string | null>
  /**
   * Says the refresh notice where the viewer's own line cannot (a package without `changedBy`, before 2.10a): the
   * host's toast lane (5.8b).
   */
  onNotice?: (text: string) => void
  /**
   * The viewer's own line, watched by the host from `createViewer` on (4.12a): a stamp taken before the upsert that
   * carries `changedBy`, and whether the line has named that person since, that is whether the package said it. Left
   * out, the line is trusted to say it.
   */
  line?: CadAnnotationsLine
  report?: (error: unknown) => void
}

/** What the host hears of the viewer's own line (its `notice` event), for `changedBy` (4.12a; 2.10a). */
export interface CadAnnotationsLine {
  stamp(): number
  named(name: string, since: number): boolean
}

/**
 * The viewer's own line as its `notice` event tells it (4.12a; 2.10a, R3-10A): whether the package says who changed a
 * GD&T item itself, from `annotations.upsert(item, {changedBy})`. It does once an upsert carrying a name brings a line
 * naming them; from then on it is trusted, since the same words again (a burst from one person) bring no new event. A
 * package before 2.10a never names anyone, so each notice goes to the host's lane instead. The host feeds `heard` from
 * `createViewer` on (the event fires on a change only, with no replay), one per viewer.
 */
export function createCadAnnotationsLine(): CadAnnotationsLine & { heard(event: ViewerEvents['notice']): void } {
  let heard = 0
  let text = ''
  let says = false
  return {
    heard: (event) => {
      heard += 1
      text = typeof event?.text === 'string' ? event.text : ''
    },
    stamp: () => heard,
    named: (name, since) => {
      if (!says && heard > since && text.includes(name)) says = true
      return says
    },
  }
}

export interface CadAnnotationsService {
  /** The contract's `services.annotations` for this file version. */
  services: ViewerServices['annotations']
  /** Reads the items and listens for changes, drawing nothing yet. */
  start(): void
  /** Draws this file version's items in the viewer, and every change from now on. */
  show(viewer: Pick<Viewer, 'commands'>): void
  /** Draws the items again (a new model of the same file version starts with none). */
  redraw(): void
  /** Reads every item again. */
  load(): Promise<void>
  items(): AnnotationView[]
  dispose(): void
}

/** An item as the lab keeps it: the lab's record, with the server's id, version and who added it. */
export function annotationViewFromWire(wire: CadAnnotationWire): AnnotationView {
  const name = wire.addedBy?.name?.trim() ?? ''
  return {
    ...(wire.record as unknown as AnnotationView),
    id: wire.id,
    version: wire.version,
    ...(name ? { addedBy: { name, initials: initialsFor(name) } } : {}),
  }
}

/** The record the route stores: the lab's item without the server's own fields. */
export function recordOf(item: AnnotationView): Record<string, unknown> {
  const { version, addedBy, ...record } = item
  void version
  void addedBy
  return record as unknown as Record<string, unknown>
}

function codeOf(error: unknown): string | null {
  return error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
    ? (error as { code: string }).code
    : null
}

/** The lab says the dropped step in its own words from `byName` (L16); the message is the route's own. */
function staleError(byName: string): Stale {
  return Object.assign(new Error('Someone else changed this annotation. Refresh before saving.'), { byName })
}

export function createCadAnnotationsService(options: CadAnnotationsServiceOptions): CadAnnotationsService {
  const { runtime } = options
  const report = options.report ?? ((error: unknown) => (globalThis.reportError ?? console.error)(error))
  const lifetime = new AbortController()
  const alive = () => !lifetime.signal.aborted
  const releases: Array<() => void> = []
  const items = new Map<string, AnnotationView>()
  /** Who last saved each item, from the stream (CC96). */
  const lastSaver = new Map<string, string>()
  /** What reads owe: items to apply (with whether only the person saved them and the version drawn before). */
  const owed = new Map<string, { own: boolean; before: string | null }>()
  /** A full read owed (the first load, a gap), and a stamp per request so a read clears only what it covered. */
  let fullOwed = false
  let fullStamp = 0
  const oweFull = () => { fullOwed = true; fullStamp += 1 }
  let viewer: Pick<Viewer, 'commands'> | null = null
  let started = false
  let readSeq = 0

  const command = (run: (commands: Viewer['commands']) => void) => {
    if (!viewer || !alive()) return
    try { run(viewer.commands) } catch (error) { report(error) }
  }
  const push = () => command((commands) => commands.annotations.replace([...items.values()]))

  const nameOf = async (userId: string | undefined): Promise<string> => {
    if (!userId) return UNKNOWN_NAME
    try { return (await options.nameOf?.(userId))?.trim() || UNKNOWN_NAME } catch { return UNKNOWN_NAME }
  }

  /**
   * Another person's item drawn with their name: the lab's line says who changed it (2.10a, R3-10A). Where it did not
   * (a package without `changedBy`), the notice goes to the host's lane as before (5.8b). An upsert that throws draws
   * nothing and says nothing.
   */
  const drawChanged = (item: AnnotationView, name: string) => {
    if (!viewer || !alive()) return
    const line = options.line
    let since = Number.NaN
    try { if (line) since = line.stamp() } catch (error) { report(error) }
    try {
      viewer.commands.annotations.upsert(item, { changedBy: name })
    } catch (error) {
      report(error)
      return
    }
    let said = true
    if (line) {
      try { said = line.named(name, since) } catch (error) { report(error); said = false }
    }
    if (said) return
    try { options.onNotice?.(refreshNotice(name)) } catch (error) { report(error) }
  }

  /**
   * Who last changed each item, by name; looked up while the list is read, so the item is drawn with it. Each name
   * keeps the saver it was looked up for: a save heard during the read changes the last saver (4.12a review fix 1).
   */
  const namesOf = async (ids: string[]) =>
    new Map(await Promise.all(ids.map(async (id) => {
      const saver = lastSaver.get(id)
      return [id, { saver, name: await nameOf(saver) }] as const
    })))

  /**
   * One read; when it is still the newest, it applies everything owed so far and clears it, and answers true. A read
   * a newer one overtook applies and clears nothing (7.3b review fix 2).
   */
  const readAndApply = async (): Promise<boolean> => {
    const seq = ++readSeq
    // What this read covers: only what was owed when it was sent (a change heard later waits for a later read).
    const taken = new Map(owed)
    const full = fullOwed
    const stamp = fullStamp
    // Another person's changes are named with the read (4.12a); a read with none waits for the list alone, as before.
    const others = [...taken].filter(([, { own }]) => !own).map(([id]) => id)
    const naming = others.length ? namesOf(others) : null
    const wires = await runtime.list({ signal: lifetime.signal })
    const names = naming ? await naming : null
    if (!alive() || seq !== readSeq) return false
    const fresh = new Map(wires.map((wire) => [wire.id, annotationViewFromWire(wire)]))
    // Another person's save of an item on show: drawn as they left it, with their name on the lab's line (R3-10A).
    // When this person saved it last, the version drawn is their own: nothing to say.
    const moved = new Set([...taken]
      .filter(([id, { own, before }]) => !own && fresh.has(id) && fresh.get(id)!.version !== before
        && lastSaver.get(id) !== options.actorId)
      .map(([id]) => id))
    // A save heard while the read was out changed the last saver, so the name looked up is not theirs: that item is
    // drawn quietly, and the new entry that save left owed has the loop's next read draw and name the right person.
    for (const id of moved) if (names?.get(id)?.saver !== lastSaver.get(id)) moved.delete(id)
    const nameFor = (id: string) => names?.get(id)?.name ?? UNKNOWN_NAME
    if (full) {
      items.clear()
      for (const [id, item] of fresh) items.set(id, item)
      push()
      for (const id of moved) drawChanged(fresh.get(id)!, nameFor(id))
    } else {
      for (const id of taken.keys()) {
        const item = fresh.get(id)
        if (item) {
          items.set(id, item)
          if (moved.has(id)) drawChanged(item, nameFor(id))
          else command((commands) => commands.annotations.upsert(item))
        } else if (items.delete(id)) {
          command((commands) => commands.annotations.remove(id))
        }
      }
    }
    for (const [id, entry] of taken) if (owed.get(id) === entry) owed.delete(id)
    if (full && fullStamp === stamp) fullOwed = false
    return true
  }

  /**
   * Reads until nothing is owed, one loop at a time (4.12a): a change heard while a read is out waits for the loop's
   * next read. Two loops each dropping the read the other overtook read on for as long as their answers came back in
   * turn (99 reads in 300 ms for two changes 1 ms apart with a 5 ms list, as landed).
   */
  let syncing: Promise<void> | null = null
  const sync = (): Promise<void> => {
    if (syncing) return syncing
    let finished = false
    const run = (async () => {
      try {
        while (alive() && (owed.size > 0 || fullOwed)) await readAndApply()
      } finally {
        finished = true
        syncing = null
      }
    })()
    // A loop with nothing to read (a closed service) finishes at once and is not kept.
    if (!finished) syncing = run
    return run
  }
  const syncQuietly = () => { sync().catch((error: unknown) => { if (alive()) report(error) }) }

  const load = () => {
    oweFull()
    return sync()
  }

  /** A refused undo step: the item read again and drawn as it is, the step dropped naming who changed it. */
  const refused = async (id: string): Promise<Stale> => {
    if (!owed.has(id)) owed.set(id, { own: true, before: items.get(id)?.version ?? null })
    await sync()
    return staleError(await nameOf(lastSaver.get(id)))
  }

  const services: ViewerServices['annotations'] = {
    save: async (item, expectedVersion) => {
      try {
        const saved = annotationViewFromWire(await runtime.save({ id: item.id, record: recordOf(item), expectedVersion: expectedVersion ?? null }))
        if (alive()) items.set(saved.id, saved)
        return saved
      } catch (error) {
        if (codeOf(error) === 'cad_annotation_conflict') throw await refused(item.id)
        throw error
      }
    },
    remove: async (id, expectedVersion) => {
      try {
        await runtime.remove({ id, expectedVersion })
      } catch (error) {
        const code = codeOf(error)
        // Gone already: what the person asked for.
        if (code !== 'RESOURCE_NOT_FOUND') {
          if (code === 'cad_annotation_conflict') throw await refused(id)
          throw error
        }
      }
      items.delete(id)
    },
  }

  const onChanged = ({ annotationId, actorId }: { annotationId: string; actorId: string | null }) => {
    if (!alive()) return
    const own = actorId !== null && actorId === options.actorId
    if (actorId) lastSaver.set(annotationId, actorId)
    const earlier = owed.get(annotationId)
    owed.set(annotationId, {
      own: (earlier?.own ?? true) && own,
      before: earlier ? earlier.before : items.get(annotationId)?.version ?? null,
    })
    syncQuietly()
  }

  return {
    services,
    start: () => {
      if (!alive() || started) return
      started = true
      try {
        releases.push(runtime.subscribe({ onChanged, onReconcile: () => { if (alive()) { oweFull(); syncQuietly() } } }))
      } catch (error) {
        report(error)
      }
      load().catch((error: unknown) => { if (alive()) report(error) })
    },
    show: (next) => {
      if (!alive()) return
      viewer = next
      push()
    },
    redraw: push,
    load,
    items: () => [...items.values()],
    dispose: () => {
      if (!alive()) return
      lifetime.abort()
      for (const release of releases.splice(0)) {
        try { release() } catch (error) { report(error) }
      }
      viewer = null
    },
  }
}
