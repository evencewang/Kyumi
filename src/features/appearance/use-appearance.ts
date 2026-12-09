import { useCallback } from 'react'
import { useTheme } from 'next-themes'
import type { Appearance } from './appearance'
import { normalizeAppearance } from './appearance'

export function useAppearance() {
  const { theme, setTheme } = useTheme()
  const appearance = normalizeAppearance(theme)
  const setAppearance = useCallback((value: Appearance) => setTheme(value), [setTheme])

  return { appearance, setAppearance }
}
