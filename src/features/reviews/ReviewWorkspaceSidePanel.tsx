import { useState, type ReactNode } from 'react'
import { FileText, MessageSquare } from 'lucide-react'
import { cn } from '@/lib/utils'

interface ReviewWorkspaceSidePanelProps {
  feedback: ReactNode
  files: ReactNode
}

export function ReviewWorkspaceSidePanel({
  feedback,
  files,
}: ReviewWorkspaceSidePanelProps) {
  const [activePanel, setActivePanel] = useState<'feedback' | 'files'>('feedback')

  return (
    <aside
      data-testid="review-left-panel"
      className="order-2 flex w-[360px] shrink-0 border-r border-border bg-background max-lg:h-[45vh] max-lg:min-h-80 max-lg:w-full max-lg:border-r-0 max-lg:border-t lg:order-1 xl:w-[392px]"
    >
      <nav aria-label="Review workspace panels" className="flex w-14 shrink-0 flex-col items-center gap-2 border-r border-border bg-muted py-3">
        <button
          type="button"
          aria-label="Feedback"
          aria-pressed={activePanel === 'feedback'}
          onClick={() => setActivePanel('feedback')}
          className={cn(
            'flex h-10 w-10 items-center justify-center rounded-lg border transition-colors',
            activePanel === 'feedback'
              ? 'border-primary bg-accent text-primary'
              : 'border-transparent bg-background text-muted-foreground hover:border-border hover:text-foreground',
          )}
          title="Feedback"
        >
          <MessageSquare className="h-4 w-4" />
        </button>
        <button
          type="button"
          aria-label="Files"
          aria-pressed={activePanel === 'files'}
          onClick={() => setActivePanel('files')}
          className={cn(
            'flex h-10 w-10 items-center justify-center rounded-lg border transition-colors',
            activePanel === 'files'
              ? 'border-primary bg-accent text-primary'
              : 'border-transparent bg-background text-muted-foreground hover:border-border hover:text-foreground',
          )}
          title="Files"
        >
          <FileText className="h-4 w-4" />
        </button>
      </nav>

      <div className="flex min-w-0 flex-1 flex-col">
        {activePanel === 'feedback' ? feedback : files}
      </div>
    </aside>
  )
}
