// The lab test handle's gate (25 R1A, R2-5A; design.md D2 "Test handle").
//
// The viewer's `test` handle exists only when `services.options.test` is true, and the app sets that only on a
// development build with `?labTest=1` in the address. A production build folds `import.meta.env.DEV` to false, so
// every branch below that could publish a handle is dropped from it.

const LAB_TEST_PARAM = 'labTest'

/** Whether this page asked for the lab test handle: a development build with `?labTest=1`. */
export function labTestRequested(search?: string): boolean {
  if (!import.meta.env.DEV) return false
  const query = search ?? (typeof window === 'undefined' ? '' : window.location.search)
  return new URLSearchParams(query).get(LAB_TEST_PARAM) === '1'
}

/** The part of the handle the page publishes: the lab's `labApp` shape plus the library's viewer and THREE. */
export interface LabTestHandleLike {
  viewer?: unknown
  THREE?: unknown
}

type LabTestGlobalName = 'labApp' | 'labViewer' | 'THREE' | 'labTestHost'
type LabTestGlobals = Partial<Record<LabTestGlobalName, unknown>>

/**
 * Sets page globals for the harness and returns the undo. The undo puts back what each name held before (the viewer
 * library sets `window.THREE` itself and keeps using it, so it is never simply deleted), and leaves a name alone that
 * someone else has set since. Does nothing on a production build.
 */
function publishGlobals(values: LabTestGlobals): () => void {
  if (!import.meta.env.DEV || typeof window === 'undefined') return () => {}
  const globals = window as unknown as LabTestGlobals
  const restore: (() => void)[] = []
  for (const [name, value] of Object.entries(values) as [LabTestGlobalName, unknown][]) {
    if (value === undefined) continue
    const had = Object.prototype.hasOwnProperty.call(globals, name)
    const previous = globals[name]
    globals[name] = value
    restore.push(() => {
      if (globals[name] !== value) return
      if (had) globals[name] = previous
      else delete globals[name]
    })
  }
  return () => { for (const undo of restore.reverse()) undo() }
}

/**
 * Publishes the handle under the lab page's globals (`window.labApp`, `window.labViewer`, `window.THREE`), as the lab
 * page does (lab-page.js), so the wave 7 harness closures read it unchanged (4.10b). A missing handle or a production
 * build publishes nothing.
 */
export function publishLabTestHandle(handle: LabTestHandleLike | undefined): () => void {
  // The DEV test here too, so a production build drops the whole call, names included.
  if (!import.meta.env.DEV || !handle) return () => {}
  return publishGlobals({ labApp: handle, labViewer: handle.viewer, THREE: handle.THREE })
}

/** The test page's own hook for the harness (`window.labTestHost`): its stand-ins and what it heard. Same gate. */
export function publishLabTestHost(host: object | undefined): () => void {
  if (!import.meta.env.DEV || !host) return () => {}
  return publishGlobals({ labTestHost: host })
}
