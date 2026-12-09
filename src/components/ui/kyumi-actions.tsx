import type { ComponentProps, HTMLAttributes, ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { KyumiIcon } from '@/design-system'
import { cn } from '@/lib/utils'

type KyumiButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger'
type KyumiButtonSize = 'md' | 'form' | 'lg'

export type KyumiButtonProps = Omit<ComponentProps<typeof Button>, 'size' | 'variant'> & {
  size?: KyumiButtonSize
  variant?: KyumiButtonVariant
}

export function KyumiButton({
  className,
  size = 'md',
  type = 'button',
  variant = 'secondary',
  ...props
}: KyumiButtonProps) {
  return (
    <Button
      className={cn('k-button', `k-button--${variant}`, `k-button--${size}`, className)}
      data-kyumi="button"
      size="sm"
      type={type}
      variant="ghost"
      {...props}
    />
  )
}

export type KyumiIconButtonProps = Omit<KyumiButtonProps, 'children' | 'size'> & {
  children: ReactNode
  label: string
}

export function KyumiIconButton({
  children,
  className,
  label,
  variant = 'ghost',
  ...props
}: KyumiIconButtonProps) {
  return (
    <KyumiButton
      aria-label={label}
      className={cn('k-icon-button', className)}
      variant={variant}
      {...props}
    >
      {children}
    </KyumiButton>
  )
}

export type KyumiRowProps = Omit<ComponentProps<typeof Button>, 'size' | 'variant'> & {
  selected?: boolean
}

export function KyumiRow({
  className,
  selected = false,
  type = 'button',
  ...props
}: KyumiRowProps) {
  return (
    <Button
      aria-current={selected ? 'page' : undefined}
      className={cn('k-row', className)}
      data-selected={selected}
      size="sm"
      type={type}
      variant="ghost"
      {...props}
    />
  )
}

export type KyumiStatusState = 'review' | 'changes' | 'approved' | 'none'

export type KyumiStatusProps = HTMLAttributes<HTMLSpanElement> & {
  state: KyumiStatusState
}

const STATUS_GLYPH = {
  approved: 'check',
  changes: 'change-request',
  none: null,
  review: 'eye',
} as const

export function KyumiStatus({
  children,
  className,
  state,
  ...props
}: KyumiStatusProps) {
  const glyph = STATUS_GLYPH[state]

  return (
    <span
      className={cn('k-status', `k-status--${state}`, className)}
      data-state={state}
      {...props}
    >
      <span aria-hidden="true" className="k-status__mark">
        {glyph ? <KyumiIcon name={glyph} /> : null}
      </span>
      <span className="k-status__label">{children}</span>
    </span>
  )
}
