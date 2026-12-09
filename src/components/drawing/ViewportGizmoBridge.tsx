import { useEffect, useRef, type RefObject } from 'react'
import { useThree, useFrame } from '@react-three/fiber'
import { ViewportGizmo, type GizmoIntentClickEvent, type GizmoIntentDragEvent } from '../../../packages/three-viewport-gizmo/dist/three-viewport-gizmo.js'
import * as THREE from 'three'

import type { CadNavigator, ViewId } from '@/lib/cad-navigator'

interface ViewportGizmoBridgeProps {
  navigatorRef: RefObject<CadNavigator | null>
  containerRef: RefObject<HTMLElement | null>
  fitSceneRef: RefObject<THREE.Object3D | null>
  /** Renders the scene for one frame in place of the default single
   * `renderer.render(scene, camera)` — the assembly viewer injects its
   * multi-pass isolation render here. The gizmo still draws after it, on top.
   * Omitted (the flat viewer) = the default render, unchanged. */
  renderFrame?: (renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera) => void
}

type GizmoEventMap = {
  intentclick: GizmoIntentClickEvent
  intentdragstart: object
  intentdrag: GizmoIntentDragEvent
  intentdragend: object
}

type EventedViewportGizmo = ViewportGizmo & {
  addEventListener<K extends keyof GizmoEventMap>(type: K, listener: (event: GizmoEventMap[K]) => void): void
  removeEventListener<K extends keyof GizmoEventMap>(type: K, listener: (event: GizmoEventMap[K]) => void): void
}

export function ViewportGizmoBridge({ navigatorRef, containerRef, fitSceneRef, renderFrame }: ViewportGizmoBridgeProps) {
  const { camera, gl, scene, size, invalidate } = useThree()
  const gizmoRef = useRef<ViewportGizmo | null>(null)

  useEffect(() => {
    const renderer = gl as THREE.WebGLRenderer
    const container = containerRef.current ?? renderer.domElement.parentElement ?? document.body
    const gizmoCamera = camera as unknown as ConstructorParameters<typeof ViewportGizmo>[0]
    const gizmoRenderer = renderer as unknown as ConstructorParameters<typeof ViewportGizmo>[1]
    // WebGL colors need resolved values, not CSS var() expressions. Read the
    // mounted surface once alongside the gizmo's existing creation lifecycle.
    const styles = window.getComputedStyle(container)
    const token = (name: string, fallback: string) => styles.getPropertyValue(name).trim() || fallback
    const raised = token('--k-bg-raised', '#ffffff')
    const canvas = token('--k-bg-canvas', '#f7fafa')
    const border = token('--k-border-default', '#e4e6e8')
    const strongBorder = token('--k-border-strong', '#d4dade')
    const primary = token('--k-text-primary', '#143642')
    const secondary = token('--k-text-secondary', '#35525f')
    const tertiary = token('--k-text-tertiary', '#4b606c')
    // The cube's labels draw on a canvas, so they take the face the mounted
    // surface renders in rather than a family named here.
    const fontFamily = styles.fontFamily || token('--k-font-sans', 'Geist, sans-serif')
    const canvasFocus = token('--k-focus-ring-on-canvas', '#dbe9ed')

    const gizmo = new ViewportGizmo(gizmoCamera, gizmoRenderer, {
      container,
      type: 'cube',
      size: 90,
      placement: 'bottom-left',
      offset: { left: 10, bottom: 10 },
      controlled: true,
      animated: true,
      speed: 4,
      background: {
        enabled: true,
        color: raised,
        opacity: 0.0,
      },
      font: {
        family: fontFamily,
        weight: '600',
      },
      corners: {
        enabled: true,
        color: border,
        opacity: 0.4,
        hover: { color: canvasFocus, opacity: 0.8 },
      },
      edges: {
        enabled: true,
        color: strongBorder,
        opacity: 0.5,
        hover: { color: canvasFocus, opacity: 0.8 },
      },
      front: { label: 'FRONT', color: raised, labelColor: primary, hover: { color: strongBorder, labelColor: primary } },
      back: { label: 'BACK', color: raised, labelColor: primary, hover: { color: strongBorder, labelColor: primary } },
      right: { label: 'RIGHT', color: canvas, labelColor: secondary, hover: { color: strongBorder, labelColor: primary } },
      left: { label: 'LEFT', color: canvas, labelColor: secondary, hover: { color: strongBorder, labelColor: primary } },
      top: { label: 'TOP', color: raised, labelColor: primary, hover: { color: strongBorder, labelColor: primary } },
      bottom: { label: 'BOTTOM', color: border, labelColor: tertiary, hover: { color: strongBorder, labelColor: primary } },
    }) as EventedViewportGizmo

    const handleIntentClick = (event: GizmoIntentClickEvent) => {
      const navigator = navigatorRef.current
      if (!navigator) return
      const basis = navigator.captureCameraBasis()
      void navigator.setView(event.viewId as ViewId, true, basis).then(() => {
        const fitScene = fitSceneRef.current
        if (fitScene) navigator.fitToScene(fitScene, true)
      })
      invalidate()
    }

    const handleIntentDragStart = () => {
      navigatorRef.current?.suspendOrbit()
    }

    const handleIntentDrag = (event: GizmoIntentDragEvent) => {
      navigatorRef.current?.orbitByPointerDelta(event.pointerDelta.x, event.pointerDelta.y)
    }

    const handleIntentDragEnd = () => {
      navigatorRef.current?.syncOrbitToControls()
      navigatorRef.current?.resumeOrbit()
      invalidate()
    }

    gizmo.addEventListener('intentclick', handleIntentClick)
    gizmo.addEventListener('intentdragstart', handleIntentDragStart)
    gizmo.addEventListener('intentdrag', handleIntentDrag)
    gizmo.addEventListener('intentdragend', handleIntentDragEnd)

    gizmoRef.current = gizmo
    const gizmoBridge = gizmo as unknown as { _domElement?: HTMLElement, target?: THREE.Vector3 }
    const gizmoElement = gizmoBridge._domElement

    const syncGizmoTarget = () => {
      const target = navigatorRef.current?.getTarget()
      if (target) gizmoBridge.target?.copy(target)
    }

    syncGizmoTarget()

    const updateGizmo = () => {
      syncGizmoTarget()
      gizmo.update()
      invalidate()
    }

    let gizmoHoverFrame: number | null = null
    const invalidateGizmo = () => {
      if (gizmoHoverFrame !== null) return
      gizmoHoverFrame = window.requestAnimationFrame(() => {
        gizmoHoverFrame = null
        invalidate()
      })
    }

    const firstFrame = window.requestAnimationFrame(() => {
      updateGizmo()
      secondFrame = window.requestAnimationFrame(updateGizmo)
    })
    let secondFrame: number | null = null

    const resizeObserver = new ResizeObserver(updateGizmo)
    resizeObserver.observe(container)
    resizeObserver.observe(renderer.domElement)
    window.addEventListener('resize', updateGizmo)
    gizmoElement?.addEventListener('pointerdown', syncGizmoTarget, { capture: true })
    gizmoElement?.addEventListener('pointerenter', invalidateGizmo)
    gizmoElement?.addEventListener('pointermove', invalidateGizmo)
    gizmoElement?.addEventListener('pointerleave', invalidateGizmo)

    return () => {
      window.cancelAnimationFrame(firstFrame)
      if (secondFrame !== null) window.cancelAnimationFrame(secondFrame)
      if (gizmoHoverFrame !== null) window.cancelAnimationFrame(gizmoHoverFrame)
      window.removeEventListener('resize', updateGizmo)
      gizmoElement?.removeEventListener('pointerdown', syncGizmoTarget, { capture: true })
      gizmoElement?.removeEventListener('pointerenter', invalidateGizmo)
      gizmoElement?.removeEventListener('pointermove', invalidateGizmo)
      gizmoElement?.removeEventListener('pointerleave', invalidateGizmo)
      gizmo.removeEventListener('intentclick', handleIntentClick)
      gizmo.removeEventListener('intentdragstart', handleIntentDragStart)
      gizmo.removeEventListener('intentdrag', handleIntentDrag)
      gizmo.removeEventListener('intentdragend', handleIntentDragEnd)
      resizeObserver.disconnect()
      gizmo.dispose()
      gizmoRef.current = null
    }
  }, [camera, containerRef, fitSceneRef, gl, invalidate, navigatorRef])

  useEffect(() => {
    gizmoRef.current?.update()
    invalidate()
  }, [invalidate, size.width, size.height])

  // Priority 1 disables R3F's auto-render, so we must render the main
  // scene ourselves, then overlay the gizmo on top.
  useFrame(({ gl: renderer }) => {
    if (renderFrame) renderFrame(renderer, scene, camera)
    else renderer.render(scene, camera)

    const gizmo = gizmoRef.current
    if (!gizmo) return

    gizmo.cameraUpdate()
    gizmo.render()
  }, 1)

  return null
}
