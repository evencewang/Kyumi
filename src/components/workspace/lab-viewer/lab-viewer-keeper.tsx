// The 3D host kept under 2D (card 4.6; C10, R2-4A, 39 F4A): while the 2D drawing shows, the lab viewer stays mounted
// and hidden, camera, cut, pins and card kept, and back to 3D is instant with no loading state. The node viewer
// remounts its stage per file version, and the 2D drawing is another file version, so the one host lives above the
// stage, in the takeover: `LabViewerKeeper` owns it and `LabViewerSlot` (the stage's 3D arm) lends it a place. The
// host's box moves into the slot while 3D shows and into a hidden parking spot in the takeover while 2D shows; the
// WebGL canvas moves with it, alive. With no keeper around (the project file route, the lab test page), the slot
// mounts the host itself, as before.
//
// The pins port travels with the file version (card 5.27). The screen gives a new port for another revision in the
// render that names that revision's file, but the kept host only hears the file one commit later (the slot's layout
// effect). Read from the screen's context, the host would read the old file's pins under the new revision (the API
// refuses that pair with 422). So the slot hands the port it rendered with, and the keeper gives the host both at once.

import {
  createContext,
  lazy,
  Suspense,
  use,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'

import { sendCadOpenSummary, startCadOpen, useOptionalProjectPermissionContext } from '@/features/_shared'
import { startEarlyCadBundleRead } from '@/features/cad-bundle'
import { prefetchCadViewerSettings } from '@/features/cad-viewer-settings'
import { AuthContext } from '@/providers/auth-context'

import { loadLabViewerHost } from './lab-viewer-code'
import { LabViewerPinsContext, useLabViewerPinsPort, type LabViewerPinsPort } from './lab-viewer-context'
import type { LabViewerHostProps } from './LabViewerHost'

const LabViewerHost = lazy(loadLabViewerHost)

type KeptProps = Pick<LabViewerHostProps,
  'fileVersionId' | 'fileName' | 'readBundle' | 'retryBundle' | 'registerBeforeLeave'> & {
  canRetry: boolean
  /** The screen's pins port of the render that named `fileVersionId` (5.27): the host gets both in one commit. */
  pinsPort: LabViewerPinsPort | null
}

interface Keeper {
  /** Puts the host's box in `place` and shows it; the returned release parks it hidden. */
  claim(place: HTMLElement): () => void
  show(props: KeptProps): void
  /** Whether the kept host already shows this file version (a slot back from 2D: the same open, nothing asked again). */
  shows(fileVersionId: string): boolean
  /** Whether a host is kept already: it then reads only the next file's own settings, never the whole load (D6). */
  hosting(): boolean
}

const LabViewerKeeperContext = createContext<Keeper | null>(null)

const BOX_CLASS = 'flex min-h-0 flex-1 flex-col'

/** Keeps one lab viewer for the takeover's life, shown in the 3D slot and parked under 2D; disposed on close. */
export function LabViewerKeeper({ children }: { children: ReactNode }) {
  const parking = useRef<HTMLDivElement>(null)
  const [box] = useState(() => {
    const element = document.createElement('div')
    element.className = BOX_CLASS
    element.dataset.labViewerBox = ''
    return element
  })
  const [props, setProps] = useState<KeptProps | null>(null)
  const [shown, setShown] = useState(false)
  const shownFileVersion = useRef<string | null>(null)
  const keeper = useMemo<Keeper>(() => ({
    claim(place) {
      box.style.removeProperty('width')
      box.style.removeProperty('height')
      box.style.removeProperty('flex')
      place.append(box)
      setShown(true)
      return () => {
        // Parked at its last size in the slot (the 2D stage is narrower: the app's own card sits beside it), so the
        // canvas, the tool row and the overlays see no resize and no relayout; back in the slot it takes the slot's.
        const { width, height } = box.getBoundingClientRect()
        if (width > 0 && height > 0) {
          box.style.width = `${width}px`
          box.style.height = `${height}px`
          box.style.flex = 'none'
        }
        // Parked while still in the page, so a later close disposes the viewer attached (see LabViewerHost).
        parking.current?.append(box)
        setShown(false)
      }
    },
    show(next) {
      shownFileVersion.current = next.fileVersionId
      setProps((current) => current
        && current.fileVersionId === next.fileVersionId && current.fileName === next.fileName
        && current.readBundle === next.readBundle && current.retryBundle === next.retryBundle
        && current.canRetry === next.canRetry && current.registerBeforeLeave === next.registerBeforeLeave
        && current.pinsPort === next.pinsPort
        ? current : next)
    },
    shows: (fileVersionId) => shownFileVersion.current === fileVersionId,
    hosting: () => shownFileVersion.current !== null,
  }), [box])

  return (
    <LabViewerKeeperContext.Provider value={keeper}>
      {children}
      {/* Out of the stage's flow, hidden and inert; the parked box keeps its last size in the slot (see claim). */}
      <div
        aria-hidden="true"
        className="lab-viewer-keeper__parking"
        data-testid="lab-viewer-parking"
        inert
        ref={parking}
        style={{
          position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column',
          visibility: 'hidden', pointerEvents: 'none', overflow: 'hidden', zIndex: -1,
        }}
      />
      {props ? createPortal(
        <LabViewerPinsContext.Provider value={props.pinsPort}>
          <Suspense fallback={null}>
            <LabViewerHost {...hostProps(props)} hidden={!shown} />
          </Suspense>
        </LabViewerPinsContext.Provider>,
        box,
      ) : null}
    </LabViewerKeeperContext.Provider>
  )
}

const hostProps = (props: KeptProps): Omit<KeptProps, 'pinsPort'> => {
  const rest: Partial<KeptProps> = { ...props }
  delete rest.pinsPort
  return rest as Omit<KeptProps, 'pinsPort'>
}

/** The stage's 3D arm: the kept viewer when a keeper is around, its own host otherwise. */
export function LabViewerSlot(props: Omit<KeptProps, 'canRetry' | 'pinsPort'> & { canRetry?: boolean }) {
  const keeper = useContext(LabViewerKeeperContext)
  // The screen's pins port of this render, handed to the keeper with this render's file version (5.27).
  const pinsPort = useLabViewerPinsPort()
  const permissions = useOptionalProjectPermissionContext()
  // Asked here, where the project's permissions are; the keeper sits above them.
  const canRetry = props.canRetry ?? Boolean(permissions?.can('files.write'))
  const place = useRef<HTMLDivElement>(null)
  const { fileVersionId, fileName, readBundle, retryBundle, registerBeforeLeave } = props
  // The app's own reads (no stand-in), and the person whose settings a new host reads: the auth context as it is, which
  // may be absent where the slot is mounted on its own (no person, no settings read ahead).
  const ownReads = !readBundle
  const userId = use(AuthContext)?.user?.id ?? null
  const settingsAsked = useRef(false)

  // The open's first timing mark (cap-cad-bundle-polling D8): the model asked for here; the host marks its readiness,
  // and the open's timing summary goes when it settles (open-importing-projects D8). Back from 2D on the file version
  // the kept host shows, nothing is asked again (the host reads nothing). The open's first bundle read starts here too,
  // with the viewer's code (open-importing-projects D6), for the host's first read to take; the display download still
  // waits for the viewer's load.
  useLayoutEffect(() => {
    if (keeper?.shows(fileVersionId)) return
    startCadOpen({ fileVersionId, path: 'reopen', onSettled: sendCadOpenSummary })
    if (ownReads) startEarlyCadBundleRead(fileVersionId)
  }, [fileVersionId, keeper, ownReads])
  // The settings read a new host's settings load takes (D6), once per slot: a kept host reads only the next file's own
  // settings, never the whole load again.
  useLayoutEffect(() => {
    if (!userId || settingsAsked.current || keeper?.hosting()) return
    settingsAsked.current = true
    prefetchCadViewerSettings({ userId, fileVersionId })
  }, [fileVersionId, keeper, userId])
  useLayoutEffect(() => {
    if (!keeper) return
    keeper.show({ fileVersionId, fileName, readBundle, retryBundle, registerBeforeLeave, canRetry, pinsPort })
  }, [canRetry, fileName, fileVersionId, keeper, pinsPort, readBundle, registerBeforeLeave, retryBundle])
  useLayoutEffect(() => {
    if (!keeper || !place.current) return
    return keeper.claim(place.current)
  }, [keeper])

  if (keeper) return <div className={BOX_CLASS} data-testid="viewer-3d-slot" ref={place} />
  return (
    <Suspense fallback={<div className="relative flex-1 bg-[var(--k-bg-canvas)]" data-testid="viewer-3d-host" />}>
      <LabViewerHost {...props} canRetry={canRetry} />
    </Suspense>
  )
}
