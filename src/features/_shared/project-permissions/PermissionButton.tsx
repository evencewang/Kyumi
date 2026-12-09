import type { ComponentProps } from 'react'
import { Button } from '@/components/ui/button'
import { TooltipContent } from '@/components/ui/tooltip'
import { DisabledReasonTooltip } from './DisabledReasonTooltip'
import { useOptionalActionGuard } from './use-can'
import type { ProjectPermissionKey } from './reasons'

type ButtonProps = ComponentProps<typeof Button>

interface PermissionButtonProps extends ButtonProps {
  permission: ProjectPermissionKey | string
  deniedReason?: string
  disabledReason?: string
  tooltipSide?: ComponentProps<typeof TooltipContent>['side']
}

export function PermissionButton({
  permission,
  deniedReason,
  disabledReason,
  tooltipSide,
  disabled,
  className,
  children,
  ...props
}: PermissionButtonProps) {
  const { allowed, reason: permissionReason } = useOptionalActionGuard(permission, deniedReason)
  const blocked = disabled || !allowed
  const reason = !allowed ? permissionReason : disabled ? disabledReason : undefined
  const wrapperFullWidth = typeof className === 'string' && className.includes('w-full')
  const button = (
    <Button
      {...props}
      disabled={blocked}
      aria-disabled={blocked || undefined}
      className={className}
    >
      {children}
    </Button>
  )

  if (!blocked || !reason) return button

  return (
    <DisabledReasonTooltip reason={reason} side={tooltipSide} className={wrapperFullWidth ? 'w-full' : undefined}>
      {button}
    </DisabledReasonTooltip>
  )
}
