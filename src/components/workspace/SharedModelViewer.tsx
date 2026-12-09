import { useEffect, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { createViewer, type FileSettings, type PersonSettings, type Viewer, type ViewerServices } from '@kyumi-ai/cad-engine'
import '@kyumi-ai/cad-engine/cad-engine.css'
import '@kyumi-ai/cad-engine/cad-engine-additions.css'
import '@kyumi-ai/cad-engine/restyle-a.css'
import { pinCameraWire } from '@/features/cad-viewer-pins'
import { sharedModelPins } from './shared-model-pins'
import { parseCadBundleRead } from '@/features/cad-bundle'
import { readSharedCadBundle, type SharedModelRendererProps } from '@/features/anonymous-sharing'
import { useAuth } from '@/hooks/use-auth'
import { documentTheme, hostKeyScope, loadRequestFor } from './lab-viewer/lab-viewer-services'

/** The guest viewer never inherits member endpoints or lab API fallbacks. */
function sharedViewerServices(onMode: (word: string) => void): ViewerServices {
  const person: PersonSettings = {}
  const file: FileSettings = {}
  const refuse = async (): Promise<never> => { throw new Error('Changes to this shared snapshot must be proposed for review.') }
  return {
    model: { load: (request, { signal }) => request.fetch(signal) },
    theme: documentTheme(),
    geometry: {
      health: async () => ({ capabilities: { contractVersions: [], operations: [] } }),
      measure: async () => ({ ok: false, error: 'Measuring is unavailable in this shared view.', status: 403 }),
    },
    pins: { move: refuse, saveDrawings: refuse, requestDelete: async () => false },
    annotations: { save: refuse, remove: refuse },
    measurements: { load: async () => ({ bundleId: null, items: [] }), save: refuse },
    settings: { person: () => person, file: () => file, patch: (fields) => { Object.assign(person, fields) }, patchFile: (fields) => { Object.assign(file, fields) } },
    host: {
      setMode: onMode, close: () => {}, askDiscard: async () => true,
      canEdit: () => false, user: () => ({ id: '', name: '', initials: '' }),
      keyScope: (event) => hostKeyScope(event, { hidden: false }),
    },
    options: { labChrome: false, ownDiscardQuestion: false, ownPinForm: false, ownThemeRow: false, phone: false, test: false },
  }
}

export function SharedModelViewer(props: SharedModelRendererProps) {
  const { session, file, issues } = props
  const latest = useRef(props)
  useEffect(() => { latest.current = props })
  const { user } = useAuth()
  const root = useRef<HTMLDivElement>(null)
  const viewer = useRef<Viewer | null>(null)
  const opened = useRef<string | null>(null)
  const read = useQuery({
    queryKey: ['shared-cad-bundle', user?.id, session.capability, session.visitor_token, file.file_version_id],
    meta: { organizationIndependent: true },
    queryFn: async ({ signal }) => parseCadBundleRead(await readSharedCadBundle(session, file.file_version_id, signal)),
    retry: false,
    refetchInterval: (query) => query.state.data?.status === 'preparing' ? 3000 : false,
    refetchOnWindowFocus: false,
  })
  useEffect(() => {
    if (!root.current) return
    const instance = createViewer(root.current, sharedViewerServices((word) => {
      if (word === 'Place Pin' && !latest.current.canComment) queueMicrotask(() => instance.commands.pins.stopPlace())
    }))
    viewer.current = instance
    const unsubscribe = [
      instance.on('model', (event) => { if (event.state === 'ready') instance.commands.pins.replace(sharedModelPins(latest.current.issues, latest.current.file.file_version_id)) }),
      instance.on('pindraft', ({ draft, calloutId }) => {
        if (!latest.current.canComment) { instance.commands.pins.stopPlace(); return }
        const camera = pinCameraWire(draft.cameraState)
        latest.current.onPinDraft({
          position: { position: draft.position, normal: draft.normal, anchor: draft.anchor, labelOffset: draft.labelOffset, headOffset3d: draft.headOffset3d, savedCut: draft.savedCut, ...(camera ? { cameraState: camera } : {}), ...(calloutId ? { calloutId } : {}) },
          cancel: () => { instance.commands.pins.stopPlace() },
        })
      }),
      instance.on('pinopen', ({ issueId }) => latest.current.onOpenIssue(issueId)),
      instance.on('dirty', ({ kind }) => { if (kind !== 'pin-draft') latest.current.onPinDraft(null) }),
    ]
    return () => { for (const off of unsubscribe) off(); viewer.current = null; opened.current = null; instance.dispose() }
  }, [])
  useEffect(() => {
    const instance = viewer.current
    if (!instance || !read.data || read.error) return
    const bundle = read.data
    if (!bundle.display && !bundle.view && bundle.status === 'preparing') { instance.showPreparing(); return }
    const key = `${file.file_version_id}:${bundle.bundleDigest}:${bundle.display ? 'ready' : 'view'}:${bundle.status}`
    if (opened.current === key) return
    opened.current = key
    void instance.load(loadRequestFor({
      fileName: file.file_name, read: bundle, view: !bundle.display && Boolean(bundle.view),
      readBundle: async (signal) => parseCadBundleRead(await readSharedCadBundle(session, file.file_version_id, signal)),
    }))
  }, [file.file_name, file.file_version_id, read.data, read.error, session])
  useEffect(() => { viewer.current?.commands.pins.replace(sharedModelPins(issues, file.file_version_id)) }, [file.file_version_id, issues])
  return <div className="relative h-full min-h-[24rem] w-full">
    <div className="h-full w-full" ref={root} />
    {read.isPending ? <p role="status" className="absolute left-4 top-4 rounded bg-background p-2">Preparing 3D view…</p> : null}
    {read.error ? <div role="alert" className="absolute inset-0 grid place-content-center bg-background p-6"><p>{read.error.message}</p><button className="mt-3 rounded border p-2" onClick={() => { void read.refetch() }}>Try again</button></div> : null}
  </div>
}
