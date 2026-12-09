import type { ComponentProps, ReactNode } from 'react'

import { Toaster } from '@/components/ui/sonner'
import { cn } from '@/lib/utils'

export function KyumiTable({ className, ...props }: ComponentProps<'table'>) {
  return <table className={cn('k-table', className)} {...props} />
}

export function KyumiTableHeader({ className, ...props }: ComponentProps<'thead'>) {
  return <thead className={cn('k-table__header', className)} {...props} />
}

export function KyumiTableBody({ className, ...props }: ComponentProps<'tbody'>) {
  return <tbody className={cn('k-table__body', className)} {...props} />
}

export function KyumiTableRow({ className, ...props }: ComponentProps<'tr'>) {
  return <tr className={cn('k-table__row', className)} {...props} />
}

export function KyumiTableHead({ className, ...props }: ComponentProps<'th'>) {
  return <th className={cn('k-table__head', className)} {...props} />
}

export function KyumiTableCell({ className, ...props }: ComponentProps<'td'>) {
  return <td className={cn('k-table__cell', className)} {...props} />
}

export function KyumiList({ className, ...props }: ComponentProps<'ul'>) {
  return <ul className={cn('k-list', className)} {...props} />
}

export function KyumiListItem({ className, ...props }: ComponentProps<'li'>) {
  return <li className={cn('k-list__item', className)} {...props} />
}

export function KyumiSkeleton({ className, ...props }: ComponentProps<'div'>) {
  return <div aria-hidden="true" className={cn('k-skeleton', className)} {...props} />
}

export interface KyumiEmptyStateProps extends ComponentProps<'section'> {
  action?: ReactNode
  description?: ReactNode
  icon?: ReactNode
  title: string
}

export function KyumiEmptyState({
  action,
  className,
  description,
  icon,
  title,
  ...props
}: KyumiEmptyStateProps) {
  return (
    <section className={cn('k-empty-state', className)} {...props}>
      {icon ? <div className="k-empty-state__icon">{icon}</div> : null}
      <h2 className="k-empty-state__title">{title}</h2>
      {description ? <p className="k-empty-state__description">{description}</p> : null}
      {action ? <div className="k-empty-state__action">{action}</div> : null}
    </section>
  )
}

export type KyumiToasterProps = Omit<ComponentProps<typeof Toaster>, 'theme'>

export function KyumiToaster({ className, ...props }: KyumiToasterProps) {
  return <Toaster {...props} className={cn('k-toaster', className)} />
}
