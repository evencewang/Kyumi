export interface DomainEventActorV1 {
  /** `share_visitor` is a guest writing through a share link (contract §5). */
  kind: 'interactive_user' | 'system' | 'worker' | 'anonymous_capability' | 'share_visitor'
  id: string | null
}

export interface DomainEventEnvelopeV1 {
  event_id: string
  dedupe_id: string
  event_type: string
  event_version: number
  delivery_scope: 'project' | 'organization' | 'principal_self' | 'anonymous_capability'
  project_id: string | null
  organization_id: string | null
  subject_user_id: string | null
  aggregate_type: string
  aggregate_id: string
  aggregate_revision: number | string
  actor: DomainEventActorV1
  operation_id: string
  occurred_at: string
  committed_at: string
  cursor: string
  schema_version: 1
  payload: Record<string, unknown>
}

export interface ProjectEventStreamHandlers {
  onReady: (cursor: string, meta?: { resumed: boolean }) => void | Promise<void>
  onEvent: (event: DomainEventEnvelopeV1) => void | Promise<void>
  onGap: (event: DomainEventEnvelopeV1) => void | Promise<void>
  /**
   * The server's current cursor after a retention expiry, or null when the
   * cursor was refused outright (wrong scope) and the stream restarts from the
   * live edge. Either way the consumer reconciles; no consumer replays history.
   */
  onResyncRequired: (cursor: string | null) => void | Promise<void>
  onAccessRevoked?: () => void | Promise<void>
}
