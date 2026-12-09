import type * as THREE from 'three'
import type { CameraControls as CameraControlsImpl } from '@react-three/drei'

export type FaceName =
  | 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom'

export type EdgeName =
  | 'front-top' | 'front-bottom' | 'front-left' | 'front-right'
  | 'back-top' | 'back-bottom' | 'back-left' | 'back-right'
  | 'left-top' | 'left-bottom' | 'right-top' | 'right-bottom'

export type CornerName =
  | 'front-top-left' | 'front-top-right' | 'front-bottom-left' | 'front-bottom-right'
  | 'back-top-left' | 'back-top-right' | 'back-bottom-left' | 'back-bottom-right'

export type ViewId = FaceName | EdgeName | CornerName

export interface CameraState {
  position: [number, number, number]
  target: [number, number, number]
  zoom: number
  fov?: number
  up?: [number, number, number]
  projection?: 'ortho' | 'perspective'
}

export interface CadNavigatorConfig {
  camera: THREE.Camera
  domElement: HTMLElement
  controls: CameraControlsImpl
  invalidate: () => void
  navigationEnabled?: boolean
  onOrbitStart?: () => void
  onOrbitEnd?: () => void
  onRest?: () => void
}

export type UpAxis = 'y' | 'z'
