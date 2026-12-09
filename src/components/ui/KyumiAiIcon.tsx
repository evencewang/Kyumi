import type { ImgHTMLAttributes } from 'react'
import { cn } from '@/lib/utils'

interface KyumiAiIconProps extends Omit<ImgHTMLAttributes<HTMLImageElement>, 'src' | 'alt'> {
  alt?: string
  decorative?: boolean
}

export function KyumiAiIcon({
  className,
  decorative = true,
  alt = 'Kyumi AI',
  ...props
}: KyumiAiIconProps) {
  const accessibilityProps = decorative
    ? { alt: '', 'aria-hidden': true }
    : { alt }

  return (
    <img
      src="/assets/kyumi-ai-robot.svg"
      width={20}
      height={20}
      className={cn('inline-block h-5 w-5 shrink-0 object-contain', className)}
      draggable={false}
      {...accessibilityProps}
      {...props}
    />
  )
}
