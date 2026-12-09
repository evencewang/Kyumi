import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

import type { FindAnotherUseOption } from './lib/find-another-use'

export function FindAnotherUseDialog({
  open,
  partName,
  options,
  onChoose,
  onOpenChange,
}: {
  open: boolean
  partName: string
  options: readonly FindAnotherUseOption[]
  onChoose: (occurrenceKey: string) => void
  onOpenChange: (open: boolean) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="workspace-mockup-dialog max-h-[90vh] overflow-hidden border border-border bg-background p-0 shadow-xl sm:max-w-[520px]">
        <DialogHeader className="gap-1 border-b border-border px-5 py-4 pr-12 text-left">
          <DialogTitle className="text-lg font-semibold text-foreground">
            Find another use
          </DialogTitle>
          <DialogDescription className="text-xs leading-relaxed text-muted-foreground">
            {partName} appears in several places. Choose the exact structure location.
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[min(60vh,420px)] overflow-y-auto px-5 py-4">
          {options.length === 0 ? (
            <p role="status" className="text-sm text-muted-foreground">
              No structure locations are currently available.
            </p>
          ) : (
            <ul aria-label={`Uses of ${partName}`} className="space-y-2">
              {options.map((option, index) => {
                const details = [
                  option.placementLabel,
                  option.referenceDesignator,
                ].filter(Boolean).join(', ')
                const position = `use ${index + 1} of ${options.length}`
                return (
                  <li key={option.occurrenceKey}>
                    <button
                      type="button"
                      aria-label={`Open ${option.pathLabel}${details ? `, ${details}` : ''}, ${position}`}
                      className="w-full rounded-lg border border-border px-3 py-3 text-left transition-colors hover:border-primary hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/35"
                      onClick={() => onChoose(option.occurrenceKey)}
                    >
                      <span className="block text-sm font-medium text-foreground">
                        {option.pathLabel}
                      </span>
                      <span className="mt-1 flex flex-wrap gap-2 text-xs text-muted-foreground">
                        {option.placementLabel ? <span>{option.placementLabel}</span> : null}
                        {option.referenceDesignator ? <span>{option.referenceDesignator}</span> : null}
                        <span>Use {index + 1} of {options.length}</span>
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>

        <DialogFooter showCloseButton className="mx-0 mb-0 rounded-none border-border bg-muted px-5 py-3" />
      </DialogContent>
    </Dialog>
  )
}
