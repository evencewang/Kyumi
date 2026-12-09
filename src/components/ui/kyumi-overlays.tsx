import type { ComponentProps } from 'react'

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuCheckboxItemIndicator,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

export const KyumiMenu = DropdownMenu
export const KyumiMenuTrigger = DropdownMenuTrigger

export function KyumiMenuContent({
  className,
  ...props
}: ComponentProps<typeof DropdownMenuContent>) {
  return <DropdownMenuContent className={cn('k-menu', className)} {...props} />
}

export function KyumiMenuItem({
  className,
  ...props
}: ComponentProps<typeof DropdownMenuItem>) {
  return <DropdownMenuItem className={cn('k-menu__item', className)} {...props} />
}

export function KyumiMenuCheckboxItem({
  className,
  ...props
}: ComponentProps<typeof DropdownMenuCheckboxItem>) {
  return <DropdownMenuCheckboxItem className={cn('k-menu__item', className)} {...props} />
}

export const KyumiMenuCheckboxItemIndicator = DropdownMenuCheckboxItemIndicator

export const KyumiMenuSeparator = DropdownMenuSeparator

export const KyumiDialog = Dialog
export const KyumiDialogTrigger = DialogTrigger

export type KyumiDialogContentProps = ComponentProps<typeof DialogContent> & {
  tone?: 'standard' | 'destructive'
}

export function KyumiDialogContent({
  className,
  overlayClassName,
  tone = 'standard',
  ...props
}: KyumiDialogContentProps) {
  return (
    <DialogContent
      className={cn('k-dialog', tone === 'destructive' && 'k-dialog--destructive', className)}
      overlayClassName={cn(
        'k-dialog-overlay',
        tone === 'destructive' && 'k-dialog-overlay--destructive',
        overlayClassName,
      )}
      {...props}
    />
  )
}

export function KyumiDialogTitle({
  className,
  ...props
}: ComponentProps<typeof DialogTitle>) {
  return <DialogTitle className={cn('k-dialog__title', className)} {...props} />
}

export function KyumiDialogDescription({
  className,
  ...props
}: ComponentProps<typeof DialogDescription>) {
  return <DialogDescription className={cn('k-dialog__description', className)} {...props} />
}

export const KyumiTooltipProvider = TooltipProvider
export const KyumiTooltip = Tooltip
export const KyumiTooltipTrigger = TooltipTrigger

export function KyumiTooltipContent({
  className,
  ...props
}: ComponentProps<typeof TooltipContent>) {
  return <TooltipContent className={cn('k-tooltip', className)} {...props} />
}
