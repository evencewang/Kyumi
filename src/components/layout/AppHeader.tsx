import { Search } from 'lucide-react'
import { useNavigate } from 'react-router-dom'

import { OPEN_COMMAND_PALETTE_EVENT } from '@/components/CommandPalette'
import { AppAccountMenu } from '@/components/layout/AppAccountMenu'
import { useAuth } from '@/hooks/use-auth'

interface AppHeaderProps {
  children?: React.ReactNode
  showSearch?: boolean
}

export function AppHeader({ children, showSearch }: AppHeaderProps) {
  const navigate = useNavigate()
  const { user } = useAuth()

  const openCommandPalette = () => {
    window.dispatchEvent(new Event(OPEN_COMMAND_PALETTE_EVENT))
  }

  return (
    <header className="flex h-[52px] shrink-0 items-center border-b border-border bg-background px-3 sm:px-5">
      <button
        type="button"
        aria-label="Go home"
        className="shrink-0 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        onClick={() => navigate('/')}
      >
        <img
          src="/kyumi-logo.png"
          alt=""
          className="h-5"
        />
      </button>

      <div className="flex min-w-0 flex-1 items-center">
        {children}
      </div>

      <div className="flex min-w-0 shrink-0 items-center gap-2 sm:gap-3">
        {user && showSearch && (
          <button
            type="button"
            onClick={openCommandPalette}
            className="hidden h-8 items-center gap-2 rounded-md border border-border bg-background px-2.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background sm:inline-flex"
            aria-label="Open command palette"
          >
            <Search className="h-3.5 w-3.5 text-muted-foreground" />
            <span>Search</span>
            <span className="rounded border border-border px-1 py-0.5 text-[10px] text-muted-foreground">⌘K</span>
          </button>
        )}
        <AppAccountMenu />
      </div>
    </header>
  )
}
