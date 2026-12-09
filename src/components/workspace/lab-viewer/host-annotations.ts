import type { AnnotationView, Viewer, ViewerServices } from '@kyumi-ai/cad-engine'

import {
  createCadAnnotationsLine,
  createCadAnnotationsRuntime,
  createCadAnnotationsService,
  type CadAnnotationsRuntime,
  type CadAnnotationsService,
} from '@/features/cad-viewer-annotations'

/**
 * GD&T frames, datums, texts, finishes and welds for the viewer on the node viewer (card 7.3b wiring; D8, R3-10A,
 * PK6 A). One viewer stays alive and loads the next model (25 R9), so `services.annotations` is fixed at
 * `createViewer` while the file version changes under it. Each file version opened gets its own service (7.3's
 * routes). The model on screen decides which one draws and takes the saves (7.3b review fix 1): a file version being
 * opened is pending and reads its items quietly; on the viewer's `model: ready` the file version of that bundle becomes
 * the shown one and draws them. A failed load leaves the model before, and its items and saves, as they were. A view
 * of another file (`model: viewing`) takes the model before off the screen: its service goes then, and none is shown
 * until the viewed file is ready.
 * Replaces 4.1a's provisional memory-only annotations (CC68: the host's own service, never the lab's).
 */
export interface HostAnnotations {
  service: ViewerServices['annotations']
  /** The viewer, once created. */
  attach(viewer: Pick<Viewer, 'on' | 'commands'>): void
  /** The model's file version being opened: its items are read, and drawn once its model is on screen. */
  open(fileVersionId: string): void
  dispose(): void
}

export function createHostAnnotations(options: {
  /** The person the viewer opened for (CC89) and the project and organisation whose events it hears. */
  userId: () => string
  projectId: () => string
  organizationId: () => string
  /** The file version a lab bundle id was read for (the host's bundle reads, 6.2). */
  fileVersionFor: (bundleId: string) => string | null
  /** A person's name by user id, for the notice and the dropped undo step (CC96). */
  nameOf?: (userId: string) => string | null | Promise<string | null>
  /** The notice where the viewer's own line cannot say it (a package without `changedBy`; 4.12a): the app's toast. */
  onNotice?: (text: string) => void
  runtimeFor?: (fileVersionId: string) => CadAnnotationsRuntime
  /**
   * The viewer's callouts may have changed (card 5.13): the model's items drawn, another person's change pushed, or
   * this person's save or removal (asked, then answered). The opened Issue's "Raised from" line reads its name again.
   */
  onCalloutsChanged?: () => void
  report?: (error: unknown) => void
}): HostAnnotations {
  const report = options.report ?? ((error: unknown) => (globalThis.reportError ?? console.error)(error))
  const runtimeFor = options.runtimeFor ?? ((fileVersionId: string) => createCadAnnotationsRuntime({
    fileVersionId,
    projectId: options.projectId(),
    userId: options.userId(),
    organizationId: options.organizationId(),
  }))
  const entries = new Map<string, CadAnnotationsService>()
  let viewer: Pick<Viewer, 'on' | 'commands'> | null = null
  let shown: string | null = null
  let pending: string | null = null
  let release: (() => void) | null = null
  // The viewer's own line, for who changed a GD&T item (4.12a): one per viewer, heard from createViewer on.
  const line = createCadAnnotationsLine()
  let releaseLine: (() => void) | null = null

  const changed = () => {
    if (!options.onCalloutsChanged) return
    try { options.onCalloutsChanged() } catch (error) { report(error) }
  }
  /** After the lab's own change, which it makes before it saves: once its store holds it. */
  const changedSoon = () => { queueMicrotask(changed) }
  /** The viewer as the services draw into it: each push tells the "Raised from" line (5.13). */
  const watched = (target: Pick<Viewer, 'on' | 'commands'>): Pick<Viewer, 'on' | 'commands'> => {
    const annotations = target.commands.annotations
    return {
      on: target.on.bind(target) as Viewer['on'],
      commands: {
        ...target.commands,
        annotations: {
          ...annotations,
          replace: (items) => {
            annotations.replace(items)
            changed()
          },
          upsert: (item, upsertOptions) => {
            annotations.upsert(item, upsertOptions)
            changed()
          },
          remove: (id) => {
            annotations.remove(id)
            changed()
          },
        },
      },
    }
  }

  const entry = (fileVersionId: string) => {
    let service = entries.get(fileVersionId)
    if (!service) {
      service = createCadAnnotationsService({
        runtime: runtimeFor(fileVersionId),
        actorId: options.userId(),
        report,
        ...(options.nameOf ? { nameOf: options.nameOf } : {}),
        ...(options.onNotice ? { onNotice: options.onNotice } : {}),
        line,
      })
      entries.set(fileVersionId, service)
      service.start()
    }
    return service
  }

  /** The model of `bundleId` is on screen: its file version draws and takes the saves. */
  const ready = (bundleId: string | undefined) => {
    const target = (bundleId ? options.fileVersionFor(bundleId) : null) ?? pending ?? shown
    if (!target || !viewer) return
    const service = entry(target)
    if (target !== shown) {
      shown = target
      service.show(viewer)
    } else {
      // The same file version's model again: the lab's store starts empty.
      service.redraw()
    }
    if (pending === target) pending = null
    for (const [fileVersionId, other] of entries) {
      if (fileVersionId === shown || fileVersionId === pending) continue
      other.dispose()
      entries.delete(fileVersionId)
    }
  }

  /**
   * A view of `bundleId` is on screen, its index still being made (open-cad-view-before-index design Decision 3). When
   * it is another file's than the one shown, that file's model is gone: its service is disposed and none is shown, so
   * nothing of it draws, saves or speaks during the wait. The viewed file's own items are drawn at its `ready`, as
   * after any load. A view of the shown file itself changes nothing here.
   */
  const viewing = (bundleId: string | undefined) => {
    const target = bundleId ? options.fileVersionFor(bundleId) : null
    if (!target || !shown || shown === target) return
    entries.get(shown)?.dispose()
    entries.delete(shown)
    shown = null
  }

  const current = () => (shown ? entries.get(shown) ?? null : null)
  const refuse = () => Promise.reject(new Error('No model is shown.'))
  return {
    service: {
      save: (item: AnnotationView, expectedVersion?: string) => {
        changedSoon()
        const saved = current()?.services.save(item, expectedVersion) ?? refuse()
        saved.then(changed, changed)
        return saved
      },
      remove: (id: string, expectedVersion: string) => {
        changedSoon()
        const removed = current()?.services.remove(id, expectedVersion) ?? refuse()
        removed.then(changed, changed)
        return removed
      },
    },
    attach: (next) => {
      if (viewer) return
      viewer = options.onCalloutsChanged ? watched(next) : next
      try {
        release = next.on('model', (event) => {
          if (event.state === 'ready') ready(event.bundleId)
          else if (event.state === 'viewing') viewing(event.bundleId)
        })
      } catch (error) {
        report(error)
      }
      // From createViewer on: the event fires on a change only, with no replay (4.12a).
      try {
        releaseLine = next.on('notice', line.heard)
      } catch (error) {
        report(error)
      }
    },
    open: (fileVersionId) => {
      pending = fileVersionId === shown ? null : fileVersionId
      entry(fileVersionId)
    },
    dispose: () => {
      try { release?.() } catch (error) { report(error) }
      release = null
      try { releaseLine?.() } catch (error) { report(error) }
      releaseLine = null
      for (const service of entries.values()) service.dispose()
      entries.clear()
      shown = null
      pending = null
      viewer = null
    },
  }
}
