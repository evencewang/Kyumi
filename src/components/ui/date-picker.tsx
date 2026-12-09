import { useState } from "react"
import { format, parse } from "date-fns"
import { Calendar as CalendarIcon, X } from "lucide-react"

import { cn } from "@/lib/utils"
import { Calendar } from "@/components/ui/calendar"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"

const ISO_DATE = "yyyy-MM-dd"

/** Parse a `yyyy-MM-dd` string as a local-midnight Date (avoids the UTC
 * off-by-one of `new Date('yyyy-mm-dd')`). Returns undefined when empty/invalid. */
function parseIsoDate(value: string): Date | undefined {
  if (!value) return undefined
  const parsed = parse(value, ISO_DATE, new Date())
  return Number.isNaN(parsed.getTime()) ? undefined : parsed
}

interface DatePickerProps {
  /** Current value as a `yyyy-MM-dd` string ('' when unset). */
  value: string
  /** Emits the next `yyyy-MM-dd` string ('' when cleared). */
  onChange: (next: string) => void
  /** Shown in the trigger when no date is selected. */
  placeholder?: string
  id?: string
  className?: string
  /** Optional portal layer for use within a nested dialog. */
  positionerClassName?: string
  disabled?: boolean
  "aria-label"?: string
}

export function DatePicker({
  value,
  onChange,
  placeholder = "yyyy-mm-dd",
  id,
  className,
  positionerClassName,
  disabled = false,
  "aria-label": ariaLabel,
}: DatePickerProps) {
  const [open, setOpen] = useState(false)
  const selected = parseIsoDate(value)

  // Bound the month/year dropdowns to a useful window around now (due dates
  // skew future). Recomputed cheaply per render; no memo needed.
  const thisYear = new Date().getFullYear()
  const startMonth = new Date(thisYear - 2, 0)
  const endMonth = new Date(thisYear + 10, 11)

  const commit = (date: Date | undefined) => {
    onChange(date ? format(date, ISO_DATE) : "")
    if (date) setOpen(false)
  }

  return (
    <Popover open={open} onOpenChange={(nextOpen) => !disabled && setOpen(nextOpen)}>
      <PopoverTrigger
        id={id}
        type="button"
        aria-label={ariaLabel}
        disabled={disabled}
        className={cn(
          "mt-1 flex w-full items-center gap-2 rounded-lg border border-border bg-background px-3 py-2.5 text-left text-sm text-foreground transition-colors hover:border-border focus:outline-none aria-expanded:border-primary aria-expanded:ring-1 aria-expanded:ring-ring disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground disabled:hover:border-border",
          className
        )}
      >
        <CalendarIcon className="h-4 w-4 shrink-0 text-muted-foreground" />
        <span className={cn("flex-1 truncate", !selected && "text-muted-foreground")}>
          {selected ? format(selected, "MMM d, yyyy") : placeholder}
        </span>
        {selected && (
          <span
            role="button"
            tabIndex={0}
            aria-label="Clear date"
            onClick={(event) => {
              event.stopPropagation()
              commit(undefined)
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault()
                event.stopPropagation()
                commit(undefined)
              }
            }}
            className="rounded p-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-muted-foreground"
          >
            <X className="h-3.5 w-3.5" />
          </span>
        )}
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={6} className="w-auto p-0" positionerClassName={positionerClassName}>
        <Calendar
          mode="single"
          selected={selected}
          defaultMonth={selected}
          onSelect={commit}
          captionLayout="dropdown"
          startMonth={startMonth}
          endMonth={endMonth}
          autoFocus
          className="p-3 [--cell-size:--spacing(9.5)]"
        />
        <div className="flex items-center justify-between border-t border-border px-3 py-2">
          <button
            type="button"
            onClick={() => commit(undefined)}
            className="text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            Clear
          </button>
          <button
            type="button"
            onClick={() => commit(new Date())}
            className="text-xs font-medium text-primary transition-colors hover:text-primary"
          >
            Today
          </button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
