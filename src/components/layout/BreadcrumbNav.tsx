import { ChevronRight, Users as UsersIcon, Bell } from 'lucide-react'
import type { ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'

interface BreadcrumbItem {
  label: string
  href?: string
}

interface BreadcrumbNavProps {
  items: BreadcrumbItem[]
  teamCount?: number
  notificationCount?: number
  actions?: ReactNode
}

export function BreadcrumbNav({
  items,
  teamCount,
  notificationCount,
  actions,
}: BreadcrumbNavProps) {
  const navigate = useNavigate()

  return (
    <div className="flex h-11 items-center justify-between border-b border-border bg-background px-4">
      {/* Breadcrumb + inline actions */}
      <div className="flex min-w-0 items-center gap-3">
        <nav className="flex items-center gap-1 text-sm">
          {items.map((item, i) => (
            <span key={i} className="flex items-center gap-1">
              {i > 0 && <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />}
              {item.href ? (
                <button
                  onClick={() => navigate(item.href!)}
                  className="text-muted-foreground transition-colors hover:text-foreground"
                >
                  {item.label}
                </button>
              ) : (
                <span className="font-medium text-foreground">{item.label}</span>
              )}
            </span>
          ))}
        </nav>
        {actions}
      </div>

      {/* Right section */}
      <div className="flex items-center gap-2">
        {typeof teamCount === 'number' && (
          <div className="flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-muted-foreground" aria-label={`${teamCount} team members`}>
            <UsersIcon className="h-3.5 w-3.5" />
            <span>{teamCount}</span>
          </div>
        )}
        {typeof notificationCount === 'number' && notificationCount > 0 && (
          <div className="relative rounded-md p-1.5 text-muted-foreground" aria-label={`${notificationCount} notifications`}>
            <Bell className="h-4 w-4" />
            <span className="absolute -right-0.5 -top-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-destructive text-[10px] font-medium text-primary-foreground">
              {notificationCount}
            </span>
          </div>
        )}
      </div>
    </div>
  )
}
