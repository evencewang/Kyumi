import { useEffect, useState, useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  LayoutDashboard,
  Settings,
} from 'lucide-react'
import {
  CommandDialog,
  Command,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandGroup,
  CommandItem,
} from '@/components/ui/command'

export const OPEN_COMMAND_PALETTE_EVENT = 'kyumi:open-command-palette'

export function CommandPalette() {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const navigate = useNavigate()

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault()
        setOpen((prev) => !prev)
      }
    }
    function handleOpenCommandPalette() {
      setOpen(true)
    }
    window.addEventListener('keydown', handleKeyDown)
    window.addEventListener(OPEN_COMMAND_PALETTE_EVENT, handleOpenCommandPalette)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener(OPEN_COMMAND_PALETTE_EVENT, handleOpenCommandPalette)
    }
  }, [])

  const runCommand = useCallback(
    (command: () => void) => {
      setOpen(false)
      setQuery('')
      command()
    },
    [],
  )

  return (
    <CommandDialog
      open={open}
      onOpenChange={(v) => {
        setOpen(v)
        if (!v) setQuery('')
      }}
      title="Command Palette"
      description="Navigate pages."
      className="sm:max-w-lg"
      showCloseButton={false}
    >
      <Command>
        <CommandInput
          placeholder="Type a page name..."
          value={query}
          onValueChange={setQuery}
        />
        <CommandList>
          <CommandEmpty>No results found.</CommandEmpty>

          <CommandGroup heading="Pages">
            <CommandItem
              value="Dashboard"
              onSelect={() => runCommand(() => navigate('/dashboard'))}
            >
              <LayoutDashboard className="text-muted-foreground" />
              <span>Dashboard</span>
            </CommandItem>
            <CommandItem
              value="Settings"
              onSelect={() => runCommand(() => navigate('/settings'))}
            >
              <Settings className="text-muted-foreground" />
              <span>Settings</span>
            </CommandItem>
          </CommandGroup>
        </CommandList>
      </Command>
    </CommandDialog>
  )
}
