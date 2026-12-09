export type ViewerModelColorMode = 'original' | 'custom'

export interface ViewerModelColor {
  mode: ViewerModelColorMode
  value: string
}

export interface ViewerModelColorPreset {
  id: string
  label: string
  color: ViewerModelColor
  swatch: string
}

export const DEFAULT_VIEWER_MODEL_COLOR: ViewerModelColor = {
  mode: 'original',
  value: '#B8C0C7',
}

export const VIEWER_MODEL_COLOR_PRESETS: ViewerModelColorPreset[] = [
  {
    id: 'original',
    label: 'Original',
    color: DEFAULT_VIEWER_MODEL_COLOR,
    swatch: 'conic-gradient(from 45deg, #B8C0C7, #D8B36A, #0D9488, #5B6B7A, #B8C0C7)',
  },
  {
    id: 'aluminum',
    label: 'Aluminum',
    color: { mode: 'custom', value: '#B8C0C7' },
    swatch: '#B8C0C7',
  },
  {
    id: 'steel',
    label: 'Steel',
    color: { mode: 'custom', value: '#7A8791' },
    swatch: '#7A8791',
  },
  {
    id: 'graphite',
    label: 'Graphite',
    color: { mode: 'custom', value: '#46505A' },
    swatch: '#46505A',
  },
  {
    id: 'teal',
    label: 'Teal',
    color: { mode: 'custom', value: '#0D9488' },
    swatch: '#0D9488',
  },
  {
    id: 'blue',
    label: 'Blue',
    color: { mode: 'custom', value: '#3B82F6' },
    swatch: '#3B82F6',
  },
]

export function isHexColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value)
}

export function normalizeViewerModelColor(raw: unknown): ViewerModelColor {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return DEFAULT_VIEWER_MODEL_COLOR
  const record = raw as Record<string, unknown>
  const mode = record.mode === 'custom' ? 'custom' : 'original'
  const value = isHexColor(record.value) ? record.value.toUpperCase() : DEFAULT_VIEWER_MODEL_COLOR.value
  return { mode, value }
}

export function viewerModelColorEquals(a: ViewerModelColor, b: ViewerModelColor): boolean {
  if (a.mode !== b.mode) return false
  if (a.mode === 'original') return true
  return a.value.toLowerCase() === b.value.toLowerCase()
}
