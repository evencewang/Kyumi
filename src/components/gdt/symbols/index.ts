import type { ComponentType } from 'react'
import type { LabelOffset } from '@/types'
import { Angularity } from './Angularity'
import { CircularRunout } from './CircularRunout'
import { Circularity } from './Circularity'
import { Concentricity } from './Concentricity'
import { Cylindricity } from './Cylindricity'
import { Flatness } from './Flatness'
import { Parallelism } from './Parallelism'
import { Perpendicularity } from './Perpendicularity'
import { Position } from './Position'
import { ProfileLine } from './ProfileLine'
import { ProfileSurface } from './ProfileSurface'
import { Straightness } from './Straightness'
import { Symmetry } from './Symmetry'
import { TotalRunout } from './TotalRunout'

export type GdtSymbolKey =
  | 'flatness'
  | 'straightness'
  | 'circularity'
  | 'cylindricity'
  | 'parallelism'
  | 'perpendicularity'
  | 'angularity'
  | 'position'
  | 'concentricity'
  | 'symmetry'
  | 'circularRunout'
  | 'totalRunout'
  | 'profileLine'
  | 'profileSurface'

export type GdtGroup = 'form' | 'orientation' | 'location' | 'runout' | 'profile'

export interface SymbolMeta {
  Icon: ComponentType<{ size?: number; className?: string }>
  label: string
  group: GdtGroup
  requiresDatum: boolean
}

export const GDT_SYMBOLS: Record<GdtSymbolKey, SymbolMeta> = {
  // Form - no datum required
  flatness: { Icon: Flatness, label: 'Flatness', group: 'form', requiresDatum: false },
  straightness: { Icon: Straightness, label: 'Straightness', group: 'form', requiresDatum: false },
  circularity: { Icon: Circularity, label: 'Circularity', group: 'form', requiresDatum: false },
  cylindricity: { Icon: Cylindricity, label: 'Cylindricity', group: 'form', requiresDatum: false },

  // Orientation - datum required
  parallelism: { Icon: Parallelism, label: 'Parallelism', group: 'orientation', requiresDatum: true },
  perpendicularity: { Icon: Perpendicularity, label: 'Perpendicularity', group: 'orientation', requiresDatum: true },
  angularity: { Icon: Angularity, label: 'Angularity', group: 'orientation', requiresDatum: true },

  // Location - datum required
  position: { Icon: Position, label: 'Position', group: 'location', requiresDatum: true },
  concentricity: { Icon: Concentricity, label: 'Concentricity', group: 'location', requiresDatum: true },
  symmetry: { Icon: Symmetry, label: 'Symmetry', group: 'location', requiresDatum: true },

  // Runout - datum required
  circularRunout: { Icon: CircularRunout, label: 'Circular Runout', group: 'runout', requiresDatum: true },
  totalRunout: { Icon: TotalRunout, label: 'Total Runout', group: 'runout', requiresDatum: true },

  // Profile - datum usually required
  profileLine: { Icon: ProfileLine, label: 'Profile of a Line', group: 'profile', requiresDatum: false },
  profileSurface: { Icon: ProfileSurface, label: 'Profile of a Surface', group: 'profile', requiresDatum: false },
}

export const GDT_GROUP_LABELS: Record<GdtGroup, string> = {
  form: 'Form',
  orientation: 'Orientation',
  location: 'Location',
  runout: 'Runout',
  profile: 'Profile',
}

export const GDT_GROUP_ORDER: GdtGroup[] = ['form', 'orientation', 'location', 'runout', 'profile']

export interface GdtPayload {
  /** Issue assessment for a newly placed callout; never part of saved geometry. */
  severity?: import('@/features/_shared').IssuePinSeverityWire
  symbol: GdtSymbolKey
  tolerance: string
  hasDiameter: boolean
  modifier: 'M' | 'L' | 'S' | null
  datumA: string | null
  datumB: string | null
  datumC: string | null
  // Canonical offset from the anchor pin, in percentage points of the drawing
  // container. Legacy frameOffsetX/Y remain readable for back-compat.
  labelOffset?: LabelOffset
  frameOffsetX?: number
  frameOffsetY?: number
}

export const DEFAULT_GDT_FRAME_OFFSET: LabelOffset = { x: 10, y: -10 }

export function formatGdtTitle(payload: GdtPayload): string {
  const meta = GDT_SYMBOLS[payload.symbol]
  const tol = payload.tolerance ? ` ${payload.tolerance}` : ''
  const datums = [payload.datumA, payload.datumB, payload.datumC].filter(Boolean).join('-')
  const to = datums ? ` to ${datums}` : ''
  return `${meta.label}${tol}${to}`
}
