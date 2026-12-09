import { useEffect, useRef } from 'react'
import type { ReactNode } from 'react'
import { ThemeProvider, useTheme } from 'next-themes'
import { APPEARANCE_STORAGE_KEY, APPEARANCE_THEMES, isAppearance } from './appearance'

function AppearanceValueGuard() {
  const { theme, setTheme } = useTheme()
  const invalidTheme = useRef<string | null>(null)

  useEffect(() => {
    if (theme !== undefined && !isAppearance(theme)) {
      invalidTheme.current = theme
      setTheme('light')
      return
    }

    if (invalidTheme.current) document.documentElement.classList.remove(invalidTheme.current)
    invalidTheme.current = null
  }, [setTheme, theme])

  useEffect(() => {
    const normalizeStoredAppearance = (event: StorageEvent) => {
      if (event.key !== APPEARANCE_STORAGE_KEY || isAppearance(event.newValue)) return

      // next-themes owns valid cross-tab changes. Stop an unsupported value before
      // its listener can expose a third theme, then normalize this tab to Light.
      event.stopImmediatePropagation()
      setTheme('light')
    }

    window.addEventListener('storage', normalizeStoredAppearance, true)
    return () => window.removeEventListener('storage', normalizeStoredAppearance, true)
  }, [setTheme])

  return null
}

export function AppearanceProvider({ children }: { children: ReactNode }) {
  return (
    <ThemeProvider
      attribute="class"
      defaultTheme="light"
      disableTransitionOnChange
      enableSystem={false}
      storageKey={APPEARANCE_STORAGE_KEY}
      themes={[...APPEARANCE_THEMES]}
    >
      <AppearanceValueGuard />
      {children}
    </ThemeProvider>
  )
}
