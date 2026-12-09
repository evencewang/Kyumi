import { cloneElement, isValidElement, type ComponentProps, type ReactElement, type ReactNode } from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

interface DisabledReasonTooltipProps {
  reason?: string
  children: ReactNode
  className?: string
  side?: ComponentProps<typeof TooltipContent>['side']
}

export function DisabledReasonTooltip({
  reason,
  children,
  className,
  side,
}: DisabledReasonTooltipProps) {
  if (!reason) return <>{children}</>
  // Avoid showing both the browser's native title bubble and the custom tooltip.
  const childWithoutNativeTitle = isValidElement<{ title?: string }>(children)
    ? cloneElement(children as ReactElement<{ title?: string }>, { title: undefined })
    : children

  return (
    <Tooltip>
      <TooltipTrigger
        render={(
          <span
            tabIndex={0}
            className={cn('inline-flex', className)}
            aria-label={reason}
          />
        )}
      >
        {childWithoutNativeTitle}
      </TooltipTrigger>
      <TooltipContent side={side}>{reason}</TooltipContent>
    </Tooltip>
  )
}
