import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

import type { FileVersionPartContext } from './file-version-context-runtime-client'

interface CommentContextChooserProps {
  open: boolean
  contexts: FileVersionPartContext[]
  onChoose: (context: FileVersionPartContext) => void
  onClose: () => void
  isOpening?: boolean
}

function nodeLabel(context: FileVersionPartContext): string {
  return context.nodeLabel?.trim()
    || (context.nodeKind === 'release' ? 'Release' : 'Change')
}

export function CommentContextChooser({
  open,
  contexts,
  onChoose,
  onClose,
  isOpening = false,
}: CommentContextChooserProps) {
  return (
    <Dialog open={open} onOpenChange={(nextOpen) => {
      if (!nextOpen && !isOpening) onClose()
    }}>
      <DialogContent className="workspace-mockup-dialog overflow-hidden border border-border bg-background p-0 shadow-xl sm:max-w-[460px]">
        <DialogHeader className="gap-1 border-b border-border px-5 py-4 pr-12 text-left">
          <DialogTitle className="text-lg font-semibold text-foreground">
            Choose a saved version
          </DialogTitle>
          <DialogDescription className="text-xs leading-relaxed text-muted-foreground">
            This comment appears in more than one saved version. Choose where to inspect it.
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[min(420px,60vh)] space-y-2 overflow-y-auto px-4 py-4">
          {contexts.map((context) => (
            <button
              key={`${context.partId}:${context.nodeId}:${context.checkinId}`}
              type="button"
              disabled={isOpening}
              onClick={() => onChoose(context)}
              className="flex min-h-14 w-full flex-col items-start rounded-xl border border-border bg-muted px-3.5 py-3 text-left transition-colors hover:border-primary hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/35 disabled:cursor-wait disabled:opacity-60"
            >
              <span className="w-full truncate text-sm font-semibold text-foreground">
                {context.partName}
              </span>
              <span className="mt-0.5 text-xs text-muted-foreground">
                {nodeLabel(context)} · Save {context.checkinSeq}
              </span>
              {context.checkinNote.trim() && (
                <span className="mt-1 line-clamp-1 text-[11px] text-muted-foreground">
                  {context.checkinNote}
                </span>
              )}
            </button>
          ))}
        </div>

        <DialogFooter className="m-0 rounded-none border-t border-border bg-muted px-5 py-4">
          <button
            type="button"
            disabled={isOpening}
            onClick={onClose}
            className="min-h-11 rounded-lg border border-border bg-background px-4 text-sm font-semibold text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/35 disabled:cursor-wait disabled:opacity-60"
          >
            Cancel
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
