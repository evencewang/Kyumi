import type { components } from '@/features/_shared'

export type AuditCategory = components['schemas']['SecurityAuditItem']['category']

export interface AuditFilters {
  category: AuditCategory | 'all'
  from: string
  to: string
}

// FastAPI includes default/null fields; the runtime client validates their presence.
export type SecurityAuditEvent = Required<components['schemas']['SecurityAuditItem']>

export type SecurityAuditPage = Omit<Required<components['schemas']['SecurityAuditPage']>, 'items'> & {
  items: SecurityAuditEvent[]
}
