import type { ComponentProps } from 'react'

import {
  KyumiDialogContent,
  KyumiMenuContent,
  KyumiTooltipContent,
} from '@/components/ui/kyumi-overlays'
import { cn } from '@/lib/utils'

const MNT_PORTAL_CLASSES = 'k-mnt-v1-9 k-mnt-nested-overlay'

export function KyumiMntMenuContent({
  className,
  ...props
}: ComponentProps<typeof KyumiMenuContent>) {
  return <KyumiMenuContent className={cn(MNT_PORTAL_CLASSES, className)} {...props} />
}

export function KyumiMntDialogContent({
  className,
  overlayClassName,
  ...props
}: ComponentProps<typeof KyumiDialogContent>) {
  return (
    <KyumiDialogContent
      className={cn(MNT_PORTAL_CLASSES, className)}
      overlayClassName={cn('k-mnt-v1-9', overlayClassName)}
      {...props}
    />
  )
}

export function KyumiMntTooltipContent({
  className,
  ...props
}: ComponentProps<typeof KyumiTooltipContent>) {
  return <KyumiTooltipContent className={cn(MNT_PORTAL_CLASSES, className)} {...props} />
}

