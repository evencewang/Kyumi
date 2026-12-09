export const APPEARANCE_STORAGE_KEY = 'kyumi:appearance:v1'
export const APPEARANCE_THEMES = ['light', 'dark'] as const

export type Appearance = (typeof APPEARANCE_THEMES)[number]

export function isAppearance(value: unknown): value is Appearance {
  return value === 'light' || value === 'dark'
}

export function normalizeAppearance(value: unknown): Appearance {
  return isAppearance(value) ? value : 'light'
}
