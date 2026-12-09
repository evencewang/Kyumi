import { Plus, type LucideIcon } from 'lucide-react'
import { KyumiButton } from '@/components/ui/kyumi-actions'

interface PlacementBannerProps {
  message: string
  onCancel?: () => void
  /** The verb the banner's own control reads; "Cancel" by default. */
  cancelLabel?: string
  /** Leading icon; defaults to Plus (new-pin placement). Reposition passes Move. */
  icon?: LucideIcon
}

export function PlacementBanner({
  message,
  onCancel,
  cancelLabel = 'Cancel',
  icon: Icon = Plus,
}: PlacementBannerProps) {
  return (
    <div className="flex items-center justify-center gap-3 border-b border-[var(--k-border-default)] bg-[var(--k-bg-raised)] px-4 py-1 text-[var(--k-text-primary)]">
      <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="[font:var(--k-text-ui)]">{message}</span>
      {onCancel ? (
        <KyumiButton
          variant="ghost"
          onClick={onCancel}
          className="ml-4 shrink-0"
        >
          {cancelLabel}
        </KyumiButton>
      ) : null}
    </div>
  )
}
