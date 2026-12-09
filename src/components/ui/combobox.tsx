import { useState } from 'react'
import { ChevronsUpDown } from 'lucide-react'

import { cn } from '@/lib/utils'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'

export interface ComboboxOption {
  value: string
  label: string
  group?: string
}

interface ComboboxProps {
  value: string
  onChange: (value: string) => void
  options: readonly ComboboxOption[]
  placeholder?: string
  emptyHint?: string
  className?: string
  /** When true, free-typed values not in `options` are accepted on Enter. */
  allowCustom?: boolean
  /** Prevents portal/focus handoff from changing the page scroll when opening. */
  preserveScrollOnOpen?: boolean
}

export function Combobox({
  value,
  onChange,
  options,
  placeholder = 'Select…',
  emptyHint = 'No matches.',
  className,
  allowCustom = true,
  preserveScrollOnOpen = false,
}: ComboboxProps) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')

  const grouped = options.reduce<Record<string, ComboboxOption[]>>((acc, opt) => {
    const key = opt.group ?? ''
    acc[key] = acc[key] ?? []
    acc[key].push(opt)
    return acc
  }, {})

  const commit = (next: string) => {
    onChange(next)
    setOpen(false)
    setQuery('')
  }

  const handleOpenChange = (nextOpen: boolean) => {
    const scrollX = window.scrollX
    const scrollY = window.scrollY
    setOpen(nextOpen)
    if (!nextOpen || !preserveScrollOnOpen) return
    window.requestAnimationFrame(() => window.scrollTo(scrollX, scrollY))
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger
        type="button"
        className={cn(
          'k-input mt-1 flex w-full items-center justify-between gap-2 text-left',
          className,
        )}
      >
        <span className={cn('truncate', !value && 'text-[var(--k-text-placeholder,var(--k-text-tertiary))]')}>{value || placeholder}</span>
        <ChevronsUpDown className="h-4 w-4 shrink-0 text-muted-foreground" />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={4}
        className="w-[--anchor-width] min-w-[260px] p-0"
      >
        <Command shouldFilter>
          <CommandInput
            placeholder="Search…"
            value={query}
            onValueChange={setQuery}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && allowCustom && query.trim()) {
                const trimmed = query.trim()
                const exact = options.find(
                  (o) => o.label.toLowerCase() === trimmed.toLowerCase(),
                )
                if (!exact) {
                  e.preventDefault()
                  commit(trimmed)
                }
              }
            }}
          />
          <CommandList>
            <CommandEmpty>
              {allowCustom && query.trim() ? (
                <button
                  type="button"
                  className="text-sm text-primary hover:underline"
                  onClick={() => commit(query.trim())}
                >
                  Use "{query.trim()}"
                </button>
              ) : (
                emptyHint
              )}
            </CommandEmpty>
            {Object.entries(grouped).map(([group, items]) => (
              <CommandGroup key={group || 'default'} heading={group || undefined}>
                {items.map((opt) => (
                  <CommandItem
                    key={opt.value}
                    value={opt.label}
                    onSelect={() => commit(opt.label)}
                    data-checked={opt.label === value}
                  >
                    {opt.label}
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
