import {
  cloneElement,
  isValidElement,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
} from 'react'

import { cn } from '@/lib/utils'
import { Tooltip, TooltipContent, TooltipTrigger } from './tooltip'

interface CursorTooltipProps {
  content: ReactNode
  children: ReactElement
  accessibleLabel?: string
  disabledTrigger?: boolean
  className?: string
  triggerClassName?: string
  side?: ComponentProps<typeof TooltipContent>['side']
  sideOffset?: ComponentProps<typeof TooltipContent>['sideOffset']
}

/**
 * Immediate Base UI tooltip that follows the pointer on both axes. Disabled
 * controls get a focusable wrapper because browsers do not reliably dispatch
 * pointer or focus events from disabled form elements.
 */
export function CursorTooltip({
  content,
  children,
  accessibleLabel,
  disabledTrigger = false,
  className,
  triggerClassName,
  side,
  sideOffset = 10,
}: CursorTooltipProps) {
  const childWithoutNativeTitle = isValidElement<{ title?: string }>(children)
    ? cloneElement(children, { title: undefined })
    : children

  return (
    <Tooltip trackCursorAxis="both" disableHoverablePopup>
      {disabledTrigger ? (
        <TooltipTrigger
          render={(
            <span
              tabIndex={0}
              aria-label={accessibleLabel}
              className={cn('inline-flex', triggerClassName)}
            />
          )}
        >
          {childWithoutNativeTitle}
        </TooltipTrigger>
      ) : (
        <TooltipTrigger render={childWithoutNativeTitle} />
      )}
      <TooltipContent role="tooltip" className={className} side={side} sideOffset={sideOffset}>
        {content}
      </TooltipContent>
    </Tooltip>
  )
}
