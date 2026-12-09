import { Check } from 'lucide-react'
import { DFM_PRIORITY_VALUES, priorityColor, priorityLabel } from '@/components/workspace/constants'
import type { IssuePriority } from '@/types'

interface DfmPriorityMenuProps {
  priority: IssuePriority
  onSelect: (priority: IssuePriority) => void
}

export function DfmPriorityMenu({ priority, onSelect }: DfmPriorityMenuProps) {
  return (
    <div
      className="absolute right-0 top-[calc(100%+6px)] z-40 w-36 rounded-[10px] border border-border bg-background p-1 shadow-lg"
      onClick={(event) => event.stopPropagation()}
    >
      {DFM_PRIORITY_VALUES.map((value) => (
        <button
          key={value}
          type="button"
          onClick={() => onSelect(value)}
          className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs font-medium text-foreground hover:bg-accent"
        >
          <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: priorityColor[value] }} />
          {priorityLabel[value]}
          {priority === value && <Check className="ml-auto h-3.5 w-3.5 text-primary" />}
        </button>
      ))}
    </div>
  )
}
