// The GPU-instanced assembly render path — a SIBLING of the flat ModelViewer, never a
// fork of it: it owns its own <Canvas> + CameraControls + CadNavigator instance
// (ModelViewer's live inside its Canvas's R3F context and cannot be reused; the
// CadNavigator CLASS is DOM-agnostic and shared).
//
// Deliberately NOT exported from the feature barrel: the workspace viewer stage
// leaf-imports this file lazily (mirroring ModelViewer's sanctioned code-splitting
// pattern in eslint.config.js), so three.js/@three.ez stay out of the main bundle.

import {
  Component,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import { Canvas, useThree } from '@react-three/fiber'
import { CameraControls, CameraControlsImpl, useGLTF } from '@react-three/drei'
import * as THREE from 'three'
import { InstancedMesh2 } from '@three.ez/instanced-mesh'
import { AlertCircle, Boxes } from 'lucide-react'

import { CadNavigator } from '@/lib/cad-navigator'
import { ViewportGizmoBridge } from '@/components/drawing/ViewportGizmoBridge'
import { useViewerPrefs, type Quat } from '@/hooks/use-viewer-prefs'
import { cn } from '@/lib/utils'
import { useModelStructureSelectionStore, type AssemblyIsolationMode } from './model-structure-selection-store'
import { usableManifest, useModelStructure } from './use-model-structure'
import { useModelStructureMaps } from './use-model-structure-maps'
import type { ModelStructureMaps } from './lib/model-structure-maps'
import { mergeSceneGeometry } from './lib/merge-scene-geometry'
import { applyIsolationStyle, reflectSelection } from './lib/reflect-selection'
import type { AssemblyGeometry, ModelStructureInstance, GeometryId, InstanceId } from './types'

/** Manifest geometry + transforms are millimeters (`glb_unit: "mm"`); the scene works
 * in meters to match the flat viewer's camera/controls tuning. Applied ONCE on the
 * wrapper group — never per instance. */
const MM_TO_SCENE = 0.001

/** Layer for the selected-overlay twins. The base pass renders the camera's default
 * layer 0 (overlay excluded); the overlay pass then clears DEPTH ONLY and renders this
 * layer, so selected parts depth-test correctly against each other while sitting on
 * top of everything the base pass drew — visible through any dimmed surface at any
 * angle. Lights enable this layer too or the overlay pass would render unlit. */
const OVERLAY_LAYER = 1

const enableOverlayLayer = (object: THREE.Object3D) => object.layers.enable(OVERLAY_LAYER)

interface RenderableMeshEntry {
  imesh: InstancedMesh2
  /** The selected-overlay twin: same instance slots/matrices/colors, rendered only in
   * reveal mode on OVERLAY_LAYER in a second, depth-cleared pass. Always at display
   * resolution — the interaction LOD swap deliberately skips it (a highlighted part
   * keeping full detail mid-orbit is a feature, and the twin is idle outside reveal). */
  overlay: InstancedMesh2
  /** Local slot i holds instanceIds[i] — same manifest order the maps used, so the
   * store's InstanceId Set addresses mesh slots without a lookup table. */
  instanceIds: InstanceId[]
  geometryId: GeometryId
  /** The full-res merged geometry this mesh returns to when interaction ends. */
  displayGeometry: THREE.BufferGeometry
  /** False only on the defensive per-primitive fallback (un-mergeable GLB): those
   * meshes each own a primitive slice, so the whole-part proxy can't stand in for
   * any single one of them. */
  lodSwappable: boolean
}

/** One material per instanced mesh: PBR params from the source template, base color
 * forced WHITE with vertexColors on — the merged geometry's baked color attribute
 * carries per-primitive color and the per-instance color channel multiplies on top,
 * so the final pixel matches the un-merged render exactly. Starts fully opaque
 * (per-instance opacity lives in the colors texture); reflectSelection turns
 * material transparency on only while reveal mode needs it. */
function makeInstancedMaterial(template: THREE.Material): THREE.Material {
  const material = template.clone()
  const colorable = material as THREE.Material & { color?: THREE.Color }
  if (colorable.color) colorable.color.set(0xffffff)
  material.vertexColors = true
  material.transparent = false
  material.opacity = 1
  material.depthWrite = true
  return material
}

/** A new BufferGeometry that SHARES the source's index + vertex attributes (the heavy
 * buffers upload to the GPU once). A distinct wrapper is required, not an optimization
 * nicety: InstancedMesh2 attaches its per-mesh `instanceIndex` attribute onto the
 * geometry object, so two meshes handed the same BufferGeometry would clobber each
 * other's index (the library then defensively deep-clones — the expensive path). */
function shareGeometryBuffers(source: THREE.BufferGeometry): THREE.BufferGeometry {
  const shared = new THREE.BufferGeometry()
  if (source.index) shared.setIndex(source.index)
  for (const name of Object.keys(source.attributes)) {
    // The base mesh has already attached ITS `instanceIndex` by the time the twin is
    // built — carrying it over would hand the twin a foreign index and trigger the
    // library's defensive deep-clone, the very copy this wrapper exists to avoid.
    if (name === 'instanceIndex') continue
    shared.setAttribute(name, source.attributes[name])
  }
  return shared
}

/** True when the per-occurrence color merely repeats the part color: the backend
 * emits `instance.color = override or geometry.color`, and the geometry color is
 * ALREADY baked into the display GLB (RWGltf writes XCAF colors as baseColorFactor).
 * Re-applying it per instance multiplied every colored part by its own color —
 * color² — crushing dark parts toward black and flattening their shading, which
 * reads as "the model lost its surface detail". Skipping the echo leaves exactly
 * the baked single application, matching the flat viewer; only a genuine
 * per-occurrence override (a color that DIFFERS from the part's) still rides the
 * per-instance channel. */
function isColorEcho(
  instanceColor: [number, number, number],
  geometryColor: [number, number, number] | null,
): boolean {
  return (
    geometryColor !== null &&
    instanceColor[0] === geometryColor[0] &&
    instanceColor[1] === geometryColor[1] &&
    instanceColor[2] === geometryColor[2]
  )
}

function buildInstancedMesh(
  geometry: AssemblyGeometry,
  bufferGeometry: THREE.BufferGeometry,
  material: THREE.Material,
  instances: ModelStructureInstance[],
  lodSwappable: boolean,
  renderer: THREE.WebGLRenderer,
): RenderableMeshEntry {
  const matrix = new THREE.Matrix4()
  const color = new THREE.Color()
  // `renderer` lets the library create its instanceIndex attribute NOW instead of on
  // first render: under frameloop="demand" a lazily-initialized mesh contributes
  // nothing to its first frame and nothing re-invalidates afterwards — the overlay
  // twin would enter reveal mode invisible until the next unrelated frame.
  const imesh = new InstancedMesh2(bufferGeometry, material, {
    capacity: instances.length,
    createEntities: false,
    renderer,
  })
  // The library's per-instance CPU cull pass (default ON) re-evaluates every frame
  // during camera motion and drops instances near the frustum edge mid-orbit/dolly.
  // At assembly scale the whole model is on screen while interacting and it's one
  // draw call per geometry either way, so the pass costs correctness and saves
  // nothing. Object-level culling still applies via the union-of-instances
  // bounding sphere; reveal-mode depth sorting is independent of this flag.
  imesh.perObjectFrustumCulled = false

  const overlayMaterial = material.clone()
  overlayMaterial.transparent = false
  overlayMaterial.opacity = 1
  overlayMaterial.depthWrite = true
  overlayMaterial.depthTest = true
  const overlay = new InstancedMesh2(shareGeometryBuffers(bufferGeometry), overlayMaterial, {
    capacity: instances.length,
    createEntities: false,
    renderer,
  })
  overlay.perObjectFrustumCulled = false
  // Whole-object culling would test the shared geometry's single-part local bounds,
  // not the instanced spread; a zero-visible-instance draw is free, so skip it.
  overlay.frustumCulled = false
  overlay.layers.set(OVERLAY_LAYER)
  overlay.visible = false

  imesh.addInstances(instances.length)
  overlay.addInstances(instances.length)
  instances.forEach((instance, localIndex) => {
    imesh.setMatrixAt(localIndex, matrix.fromArray(instance.transform))
    overlay.setMatrixAt(localIndex, matrix)
    overlay.setVisibilityAt(localIndex, false)
    if (instance.color && !isColorEcho(instance.color, geometry.color)) {
      const [r, g, b] = instance.color
      color.setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace)
      imesh.setColorAt(localIndex, color)
      overlay.setColorAt(localIndex, color)
    }
  })
  // Pre-warm the per-instance opacity channel: the first setOpacityAt flips the
  // library's program cache key (a shader recompile) — pay it at build, not on the
  // user's first isolation click. Writing 1 to slot 0 changes nothing visually.
  imesh.setOpacityAt(0, 1)
  return {
    imesh,
    overlay,
    instanceIds: instances.map((instance) => instance.instance_id),
    geometryId: geometry.id,
    displayGeometry: bufferGeometry,
    lodSwappable,
  }
}

/** One InstancedMesh2 per unique geometry: a GLB's mesh primitives are merged into a
 * single BufferGeometry (world transforms + per-primitive colors baked — see
 * merge-scene-geometry.ts), so draw calls and per-frame culling passes scale with
 * unique parts, not the exporter's primitive fan-out. Capacity = the part's instance
 * count, each slot's matrix set from the manifest's 16-float column-major mm world
 * transform; the manifest transform is the ONLY per-instance matrix.
 *
 * No BVH is built: picking is not wired in v1 (nothing raycasts these meshes) and
 * frustum culling uses the library's linear path, which reads the CURRENT geometry's
 * bounding sphere each pass — exactly what keeps culling correct when the
 * interaction LOD swaps geometries. */
function buildInstancedScene(
  geometries: AssemblyGeometry[],
  scenes: THREE.Object3D[],
  maps: ModelStructureMaps,
  renderer: THREE.WebGLRenderer,
): { root: THREE.Group; entries: RenderableMeshEntry[] } {
  const root = new THREE.Group()
  const entries: RenderableMeshEntry[] = []

  geometries.forEach((geometry, index) => {
    const scene = scenes[index]
    const instances = maps.instancesByGeometry.get(geometry.id) ?? []
    if (!scene || instances.length === 0) return

    const merged = mergeSceneGeometry(scene)
    if (merged) {
      entries.push(
        buildInstancedMesh(
          geometry,
          merged.geometry,
          makeInstancedMaterial(merged.templateMaterial),
          instances,
          true,
          renderer,
        ),
      )
      return
    }

    // Defensive fallback (our exporters can't produce an un-mergeable GLB): one
    // mesh per primitive, its own cloned material, no color bake, no LOD swap —
    // never lose geometry over a merge failure.
    scene.traverse((child) => {
      if (!(child as THREE.Mesh).isMesh) return
      const source = child as THREE.Mesh
      const clonedGeometry = source.geometry.clone()
      clonedGeometry.applyMatrix4(source.matrixWorld)
      const sourceMaterial = Array.isArray(source.material) ? source.material[0] : source.material
      const material = sourceMaterial.clone()
      material.transparent = false
      material.opacity = 1
      material.depthWrite = true
      entries.push(
        buildInstancedMesh(geometry, clonedGeometry, material, instances, false, renderer),
      )
    })
  })

  for (const entry of entries) {
    root.add(entry.imesh)
    root.add(entry.overlay)
  }
  return { root, entries }
}

/** Points each swappable mesh at its proxy geometry (interacting) or its full-res
 * display geometry (idle). InstancedMesh2 geometry assignment is first-class — the
 * setter re-attaches the mesh's instanceIndex attribute — and all per-instance
 * state (matrices / visibility / opacity / color textures) is geometry-independent,
 * so isolation state survives the swap untouched. */
function applyLodGeometries(
  entries: RenderableMeshEntry[],
  proxies: ReadonlyMap<GeometryId, THREE.BufferGeometry> | null,
): void {
  for (const entry of entries) {
    const target = (entry.lodSwappable ? proxies?.get(entry.geometryId) : undefined) ?? entry.displayGeometry
    if (entry.imesh.geometry !== target) entry.imesh.geometry = target
  }
}

/** Bounds + symmetric ortho clip + home framing for the group's CURRENT transform
 * (call after the orientation quaternion is applied). Module-level because it
 * writes camera properties — forbidden inside hook bodies by the compiler. */
function frameCameraToGroup(
  camera: THREE.Camera,
  sceneGroup: THREE.Group,
  navigator: CadNavigator | null,
): void {
  const sphere = new THREE.Box3().setFromObject(sceneGroup).getBoundingSphere(new THREE.Sphere())
  if (camera instanceof THREE.OrthographicCamera && sphere.radius > 0) {
    const clipRange = sphere.radius * 10
    camera.near = -clipRange
    camera.far = clipRange
    camera.updateProjectionMatrix()
  }
  navigator?.frameHome(sceneGroup)
}

function disposeInstancedScene(entries: RenderableMeshEntry[]): void {
  const disposeMaterial = (material: THREE.Material | THREE.Material[]) => {
    if (Array.isArray(material)) material.forEach((m) => m.dispose())
    else material.dispose()
  }
  for (const { imesh, overlay, displayGeometry } of entries) {
    // imesh.geometry may currently BE a proxy — those are owned and disposed by
    // AssemblyProxyGeometries; the display geometry is this entry's to release.
    // The overlay's geometry is a thin wrapper over the SAME buffers (its dispose
    // is redundant but harmless — attribute GPU buffers deallocate per attribute).
    displayGeometry.dispose()
    overlay.geometry.dispose()
    disposeMaterial(imesh.material)
    disposeMaterial(overlay.material)
    imesh.dispose()
    overlay.dispose()
  }
}

interface ProxyGeometryState {
  /** Identity token: the geometry list these proxies were merged for. Consumers
   * ignore a map built for another version's list instead of pointing fresh meshes
   * at geometries a concurrent commit is about to dispose. */
  forGeometries: AssemblyGeometry[]
  byGeometry: Map<GeometryId, THREE.BufferGeometry>
}

/** Loads + merges the proxy GLBs in its own suspense boundary so the full-res view
 * never waits on them; reports the merged set up for the interaction LOD swap. */
function AssemblyProxyGeometries({
  geometries,
  onLoaded,
}: {
  geometries: AssemblyGeometry[]
  onLoaded: (state: ProxyGeometryState | null) => void
}) {
  const urls = useMemo(() => geometries.map((geometry) => geometry.proxy_glb as string), [geometries])
  const gltfs = useGLTF(urls)

  const byGeometry = useMemo(() => {
    const map = new Map<GeometryId, THREE.BufferGeometry>()
    geometries.forEach((geometry, index) => {
      const merged = mergeSceneGeometry(gltfs[index].scene)
      if (merged) map.set(geometry.id, merged.geometry)
    })
    return map
  }, [geometries, gltfs])

  useEffect(() => {
    onLoaded({ forGeometries: geometries, byGeometry })
    return () => onLoaded(null)
  }, [geometries, byGeometry, onLoaded])

  useEffect(
    () => () => {
      for (const geometry of byGeometry.values()) geometry.dispose()
    },
    [byGeometry],
  )

  return null
}

interface ProxyLoadBoundaryProps {
  children: ReactNode
  onError: () => void
}

/** A failed proxy load must degrade to full-res-only, never break the viewport
 * (mirrors ModelViewer's boundary around its ProxyScene). */
class ProxyLoadBoundary extends Component<ProxyLoadBoundaryProps, { hasError: boolean }> {
  state = { hasError: false }

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true }
  }

  componentDidCatch() {
    this.props.onError()
  }

  render() {
    if (this.state.hasError) return null
    return this.props.children
  }
}

interface AssemblySceneProps {
  geometries: AssemblyGeometry[]
  maps: ModelStructureMaps
  sceneGroupRef: RefObject<THREE.Group | null>
  orientation: Quat
  isInteracting: boolean
  interactionProxyLodEnabled: boolean
  onReady: () => void
}

function AssemblyScene({
  geometries,
  maps,
  sceneGroupRef,
  orientation,
  isInteracting,
  interactionProxyLodEnabled,
  onReady,
}: AssemblySceneProps) {
  const invalidate = useThree((state) => state.invalidate)
  const gl = useThree((state) => state.gl)
  // Signed display-GLB URLs, one per renderable unique geometry, loaded in one
  // suspense pass; index-aligned with `geometries`.
  const displayUrls = useMemo(
    () => geometries.map((geometry) => geometry.display_glb as string),
    [geometries],
  )
  // Empty unless the interaction LOD is opted in: the proxies exist for exactly the
  // LARGEST parts, so swapping them mid-orbit visibly flattens the dominant surfaces
  // (chamfers/fillets/embossing collapse, baked face colors go with them). ModelViewer
  // shipped the same swap and then gated it off behind interactionProxyLodEnabled
  // (142cd34, default false, no caller enables it) — this mirrors that gate, keeping
  // the machinery for when proxy quality can carry it. Disabled ⇒ the proxy GLBs are
  // never even fetched. See docs/architecture/viewer-interaction-proxy-lod.md.
  const proxyGeometries = useMemo(
    () =>
      interactionProxyLodEnabled
        ? geometries.filter((geometry) => geometry.proxy_glb != null)
        : [],
    [geometries, interactionProxyLodEnabled],
  )
  const gltfs = useGLTF(displayUrls)

  // Evict the loader cache for URLs that LEFT the set (display AND proxy): signed
  // URLs are unique per fetch (token + expiry), so without eviction every version
  // switch and every signed-URL refresh would keep a whole parsed GLTF set alive
  // for the session. Deliberately diffed in the effect BODY, never an unmount
  // cleanup: a cleanup fires on StrictMode's simulated unmount too, which would
  // clear URLs still on screen and force a re-suspend + refetch on the next
  // re-render. The final set stays cached until a different set replaces it
  // (bounded at one version's GLBs, and reopening the same version skips a refetch).
  const sessionUrls = useMemo(
    () => [...displayUrls, ...proxyGeometries.map((geometry) => geometry.proxy_glb as string)],
    [displayUrls, proxyGeometries],
  )
  const previousUrlsRef = useRef<string[] | null>(null)
  useEffect(() => {
    const previous = previousUrlsRef.current
    previousUrlsRef.current = sessionUrls
    if (!previous) return
    const stale = previous.filter((url) => !sessionUrls.includes(url))
    if (stale.length > 0) useGLTF.clear(stale)
  }, [sessionUrls])

  const { root, entries } = useMemo(
    () => buildInstancedScene(geometries, gltfs.map((gltf) => gltf.scene), maps, gl),
    [geometries, gltfs, maps, gl],
  )

  useEffect(() => () => disposeInstancedScene(entries), [entries])

  useEffect(() => {
    onReady()
  }, [entries, onReady])

  // Quantifies the per-primitive fan-out the merge removes (entries ≈ geometries;
  // a gap means fallback per-primitive meshes were built).
  useEffect(() => {
    if (import.meta.env.DEV) {
      console.info(
        `[assembly] ${entries.length} InstancedMesh2 for ${geometries.length} renderable geometries`,
      )
    }
  }, [entries, geometries])

  // The single `reflect` effect — the ONLY code that touches three.js per-instance
  // channels (visibility / opacity / color). Tree, menu, and future surfaces all
  // drive it through the store; it runs on state change, never per frame. The ref
  // remembers what these exact entries already show so unchanged instances are
  // skipped; fresh entries (version switch) always take the full pass.
  const mode = useModelStructureSelectionStore((state) => state.mode)
  const selected = useModelStructureSelectionStore((state) => state.selected)
  const decoration = useModelStructureSelectionStore((state) => state.decoration)
  const lastReflectedRef = useRef<{
    entries: RenderableMeshEntry[]
    mode: AssemblyIsolationMode
    selected: ReadonlySet<InstanceId>
  } | null>(null)
  useEffect(() => {
    const last = lastReflectedRef.current
    reflectSelection(entries, mode, selected, last && last.entries === entries ? last : null)
    lastReflectedRef.current = { entries, mode, selected }
    invalidate()
    // `decoration` is a dependency now so the future diff mode re-reflects on
    // decoration change without touching this effect.
  }, [mode, selected, decoration, entries, invalidate])

  // Material style is a separate axis from selection: reflectSelection owns which
  // instances are dimmed; this owns HOW the dimmed set renders. Blended is used in
  // motion as well as at rest: with depthWrite off a translucent fragment can never
  // be depth-DISCARDED (that was the dropout bug), and at 0.15 alpha a wrong blend
  // order shifts a stacked pixel imperceptibly — while the alternative, alphaHash
  // during motion, stippled every dimmed surface into visible "dust" (user-rejected).
  // The 'hashed' style stays available for scenes where order artifacts ever grow
  // visible. One style also means no shader-program flip on orbit start/stop.
  useEffect(() => {
    applyIsolationStyle(entries, mode, 'blended')
    invalidate()
  }, [entries, mode, invalidate])

  // Interaction LOD: while orbiting/dollying, swap each mesh to its decimated proxy
  // geometry; swap back to full-res on idle. A stale proxy map (built for another
  // version's geometry list) is ignored — fingerprint-keyed ids could otherwise
  // resurrect geometries scheduled for disposal.
  const [proxyState, setProxyState] = useState<ProxyGeometryState | null>(null)
  const activeProxies =
    isInteracting && proxyState && proxyState.forGeometries === proxyGeometries
      ? proxyState.byGeometry
      : null
  useEffect(() => {
    applyLodGeometries(entries, activeProxies)
    invalidate()
  }, [entries, activeProxies, invalidate])

  const sceneQuaternion = useMemo(
    () => new THREE.Quaternion(orientation[0], orientation[1], orientation[2], orientation[3]),
    [orientation],
  )

  return (
    // Orientation mirrors the flat viewer: the OCC exporters emit Z-up geometry
    // (manifest transforms live in the SAME frame, so they compose correctly with
    // each other) while the shared CadNavigator drives a Y-up camera. The file's
    // orientation quaternion — CANONICAL_Z_UP by default — reconciles the two at
    // exactly ONE level, this group; instance matrices are applied raw, so there
    // is no double-rotation.
    <group ref={sceneGroupRef} quaternion={sceneQuaternion} scale={MM_TO_SCENE}>
      {/* No pointer handlers ON PURPOSE: v1 picking was a no-op, yet its mere
          presence made R3F raycast the whole instanced subtree on every hover.
          Re-enabling picking later = add an onClick here (event.instanceId indexes
          the hit entry's instanceIds) and, if hover-rate raycasts then need
          acceleration, imesh.computeBVH() at build. */}
      <primitive object={root} />
      {proxyGeometries.length > 0 ? (
        <ProxyLoadBoundary
          key={sessionUrls.join('|')}
          onError={() => setProxyState(null)}
        >
          <Suspense fallback={null}>
            <AssemblyProxyGeometries geometries={proxyGeometries} onLoaded={setProxyState} />
          </Suspense>
        </ProxyLoadBoundary>
      ) : null}
    </group>
  )
}

interface AssemblyStageProps {
  geometries: AssemblyGeometry[]
  maps: ModelStructureMaps
  orientation: Quat
  /** The viewer's outer div — the gizmo overlays its own DOM into this container. */
  gizmoContainerRef: RefObject<HTMLElement | null>
  interactionProxyLodEnabled: boolean
}

/** Inside-Canvas host: owns CameraControls + a CadNavigator instance (the same class
 * the flat viewer uses — rotation stays with the navigator, controls keep pan/zoom),
 * frames the assembly once its meshes are built, and derives the `isInteracting`
 * flag (orbit via CadNavigator hooks, pan/dolly via R3F's performance regression —
 * the same two signals ModelViewer uses) that drives the proxy-LOD swap. */
function AssemblyStage({
  geometries,
  maps,
  orientation,
  gizmoContainerRef,
  interactionProxyLodEnabled,
}: AssemblyStageProps) {
  const { camera, gl, invalidate } = useThree()
  const regressed = useThree((state) => state.performance.current < 1)
  const regressPerformance = useThree((state) => state.performance.regress)
  const controlsRef = useRef<CameraControlsImpl | null>(null)
  const navigatorRef = useRef<CadNavigator | null>(null)
  const sceneGroupRef = useRef<THREE.Group | null>(null)
  /** The geometry list the camera was last framed for. Identity-keyed (not a boolean):
   * a version switch swaps `geometries` WITHOUT remounting this stage, and keeping the
   * previous version's camera is actively dangerous — a later fit preserves the stale
   * camera distance while tightening near/far to the new model's radius, clipping the
   * whole assembly out of view (mirrors ModelViewer, which re-frames per loaded scene). */
  const framedForRef = useRef<AssemblyGeometry[] | null>(null)
  const [isOrbiting, setIsOrbiting] = useState(false)
  const isInteracting = isOrbiting || regressed

  useEffect(() => {
    const frameId = window.requestAnimationFrame(() => {
      const controls = controlsRef.current
      if (!controls) return
      navigatorRef.current = new CadNavigator({
        camera,
        domElement: gl.domElement,
        controls,
        invalidate,
        onOrbitStart: () => setIsOrbiting(true),
        onOrbitEnd: () => setIsOrbiting(false),
      })
    })
    return () => {
      window.cancelAnimationFrame(frameId)
      navigatorRef.current?.dispose()
      navigatorRef.current = null
    }
  }, [camera, gl, invalidate])

  // F-key: snap to nearest face then fit (same handler contract as the flat viewer).
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key !== 'f' && e.key !== 'F') return
      const target = e.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return
      const nav = navigatorRef.current
      const sceneGroup = sceneGroupRef.current
      if (nav && sceneGroup) void nav.snapAndFit(sceneGroup)
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [])

  // Pan/dolly/programmatic transitions flow through CameraControls, not the
  // navigator — regress R3F performance on its motion events (mirrors ModelViewer)
  // so they count as interaction too, recovering after the debounce window.
  useEffect(() => {
    type MotionControls = {
      addEventListener: (type: string, listener: () => void) => void
      removeEventListener: (type: string, listener: () => void) => void
    }
    const MOTION_EVENTS = ['control', 'transitionstart']
    const onMotion = () => regressPerformance()
    let raf = 0
    let attached: MotionControls | null = null

    const attach = () => {
      const current = controlsRef.current as unknown as MotionControls | null
      if (!current) {
        raf = window.requestAnimationFrame(attach)
        return
      }
      attached = current
      for (const evt of MOTION_EVENTS) current.addEventListener(evt, onMotion)
    }
    attach()

    return () => {
      window.cancelAnimationFrame(raf)
      if (attached) {
        for (const evt of MOTION_EVENTS) attached.removeEventListener(evt, onMotion)
      }
    }
  }, [regressPerformance])

  const frameScene = useCallback(() => {
    const sceneGroup = sceneGroupRef.current
    if (!sceneGroup) return
    frameCameraToGroup(camera, sceneGroup, navigatorRef.current)
  }, [camera])

  // The frame the gizmo bridge renders on our behalf (it owns the R3F loop at
  // priority 1). Outside reveal this is exactly the default single render. In
  // reveal, a second pass draws the selected-overlay layer over a cleared depth
  // buffer: selected parts occlude each other correctly but sit on top of every
  // dimmed surface — visible through anything, at every angle. Depth is cleared,
  // color is not (autoClear off), so the base image stays; the gizmo then draws
  // after this whole frame and stays on top.
  const renderFrame = useCallback(
    (renderer: THREE.WebGLRenderer, scene: THREE.Scene, frameCamera: THREE.Camera) => {
      renderer.render(scene, frameCamera)
      if (useModelStructureSelectionStore.getState().mode !== 'reveal') return
      renderer.autoClear = false
      renderer.clearDepth()
      frameCamera.layers.set(OVERLAY_LAYER)
      renderer.render(scene, frameCamera)
      frameCamera.layers.set(0)
      renderer.autoClear = true
    },
    [],
  )

  // Frame home + symmetric ortho clip once this version's instanced meshes exist.
  // Double-rAF (mirroring ModelViewer) lets R3F flush world matrices first — the
  // group's quaternion is already applied, so bounds capture the rotated model.
  const handleSceneReady = () => {
    if (framedForRef.current === geometries) return
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (!sceneGroupRef.current || framedForRef.current === geometries) return
        framedForRef.current = geometries
        frameScene()
      })
    })
  }

  // A mid-session up-axis change (saved prefs load, or the user re-orients in the
  // flat viewer) rotates the same group — re-fit bounds/clip/home to the new frame.
  const previousOrientationRef = useRef(orientation)
  useEffect(() => {
    if (previousOrientationRef.current === orientation) return
    previousOrientationRef.current = orientation
    if (framedForRef.current === null) return
    let cancelled = false
    requestAnimationFrame(() => {
      if (cancelled) return
      requestAnimationFrame(() => {
        if (!cancelled) frameScene()
      })
    })
    return () => {
      cancelled = true
    }
  }, [orientation, frameScene])

  return (
    <>
      <AssemblyScene
        geometries={geometries}
        maps={maps}
        sceneGroupRef={sceneGroupRef}
        orientation={orientation}
        isInteracting={isInteracting}
        interactionProxyLodEnabled={interactionProxyLodEnabled}
        onReady={handleSceneReady}
      />
      {/* Same controls contract as the flat viewer: CadNavigator owns orbit; the
          controls keep pan (truck), zoom, and programmatic transitions. */}
      <CameraControls
        ref={controlsRef}
        dollyToCursor
        infinityDolly={false}
        smoothTime={0.2}
        draggingSmoothTime={0.08}
        dollySpeed={2.6}
        truckSpeed={1.5}
        minZoom={0.01}
        maxZoom={100}
        minDistance={0.01}
        maxDistance={1000}
      />
      <ViewportGizmoBridge
        navigatorRef={navigatorRef}
        containerRef={gizmoContainerRef}
        fitSceneRef={sceneGroupRef}
        renderFrame={renderFrame}
      />
    </>
  )
}

class ModelStructureViewerErrorBoundary extends Component<
  { children: ReactNode },
  { hasError: boolean }
> {
  state = { hasError: false }

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-muted">
          <AlertCircle className="h-8 w-8 text-muted-foreground" />
          <p className="text-sm font-medium text-[var(--k-text-secondary)]">Couldn't load assembly meshes</p>
          <p className="text-xs text-muted-foreground">Reopen the Model structure panel to retry.</p>
        </div>
      )
    }
    return this.props.children
  }
}

export interface ModelStructureViewerProps {
  fileVersionId: string
  className?: string
  /** Opt-in swap to decimated proxy geometry while orbiting/dollying. Off by default
   * for the same reason ModelViewer's flag is: the proxies' visual drop on the biggest
   * parts reads as the model losing its surface detail mid-motion. */
  interactionProxyLodEnabled?: boolean
}

/** The instanced assembly viewport for a READY, structured file version. The caller
 * (the workspace viewer stage) decides WHEN to mount this instead of the flat
 * ModelViewer; a version without a usable manifest renders a quiet placeholder. */
export function ModelStructureViewer({
  fileVersionId,
  className,
  interactionProxyLodEnabled = false,
}: ModelStructureViewerProps) {
  const { data } = useModelStructure(fileVersionId)
  const manifest = usableManifest(data)
  const bundle = useModelStructureMaps(manifest)
  // Same per-file source the flat viewer keys its scene-root rotation off, so the
  // two viewers can never disagree on up-axis and a saved custom orientation
  // carries over. Defaults to CANONICAL_Z_UP (the OCC exporters emit Z-up).
  const prefs = useViewerPrefs(fileVersionId)
  const orientation = prefs.data.orientation
  // Gizmo overlay host: the bridge appends its own canvas to this div (same
  // pattern as ModelViewer's viewerRootRef).
  const viewerRootRef = useRef<HTMLDivElement | null>(null)

  // `display_glb == null` is the SOLE render-skip signal (non-renderable leaf or
  // failed export) — those geometries keep their tree rows/instances for identity,
  // but load no mesh. `skipped_components` is diagnostic-only and never consulted.
  const renderableGeometries = useMemo(
    () => manifest?.geometries.filter((geometry) => geometry.display_glb != null) ?? [],
    [manifest],
  )

  if (!manifest || !bundle || renderableGeometries.length === 0) {
    return (
      <div className={cn('flex h-full w-full items-center justify-center bg-muted', className)}>
        <p className="text-sm text-muted-foreground">No renderable assembly components.</p>
      </div>
    )
  }

  return (
    <div ref={viewerRootRef} className={cn('relative h-full w-full', className)}>
      <ModelStructureViewerErrorBoundary>
        <Suspense
          fallback={
            <div className="flex h-full w-full items-center justify-center bg-muted">
              <p className="text-sm text-muted-foreground">Loading assembly…</p>
            </div>
          }
        >
          <Canvas
            orthographic
            camera={{ zoom: 1, near: 0.01, far: 100000 }}
            className="!h-full !w-full"
            frameloop="demand"
            performance={{ min: 0.5, debounce: 200 }}
            dpr={[1, 1.5]}
            gl={{
              antialias: true,
              toneMapping: THREE.ACESFilmicToneMapping,
              powerPreference: 'high-performance',
            }}
          >
            {/* Every light also enables OVERLAY_LAYER: the renderer collects only
                lights whose layers intersect the rendering camera's, so without
                this the selected-overlay pass (camera on OVERLAY_LAYER alone)
                would draw unlit, near-black parts. */}
            <hemisphereLight args={['#ffffff', '#8a8a8a', 0.6]} onUpdate={enableOverlayLayer} />
            <ambientLight intensity={0.35} onUpdate={enableOverlayLayer} />
            <directionalLight position={[5, 10, 7]} intensity={1.1} onUpdate={enableOverlayLayer} />
            <directionalLight position={[-5, 2, -5]} intensity={0.45} onUpdate={enableOverlayLayer} />
            <directionalLight position={[0, -5, 3]} intensity={0.2} onUpdate={enableOverlayLayer} />
            <AssemblyStage
              geometries={renderableGeometries}
              maps={bundle.maps}
              orientation={orientation}
              gizmoContainerRef={viewerRootRef}
              interactionProxyLodEnabled={interactionProxyLodEnabled}
            />
          </Canvas>
        </Suspense>
      </ModelStructureViewerErrorBoundary>

      <div className="pointer-events-none absolute left-3 top-3 flex items-center gap-1.5">
        <div className="flex items-center gap-1.5 rounded-md bg-background/80 px-2 py-1 text-[10px] font-medium text-muted-foreground shadow-sm backdrop-blur-sm">
          <Boxes className="h-3 w-3" />
          Model structure
        </div>
        <div className="flex items-center gap-1.5 rounded-md bg-background/80 px-2 py-1 text-[10px] font-medium text-muted-foreground shadow-sm backdrop-blur-sm">
          Press <kbd className="rounded border border-border bg-background px-1 text-[9px] text-[var(--k-text-secondary)]">F</kbd> to center model
        </div>
      </div>
    </div>
  )
}
