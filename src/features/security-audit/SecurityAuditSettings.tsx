import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { KyumiInput } from '@/components/ui/kyumi-forms'
import { useSecurityAudit } from './use-security-audit'
import type { AuditFilters, SecurityAuditEvent } from './types'

const EVENT_LABELS: Record<string, string> = {
  org_session_access_started: 'Session first accessed this organization',
  auth_logout_completed: 'Signed out of all sessions',
  auth_session_revoked: 'Session revoked by global sign out',
  auth_logout_unknown: 'Sign out could not be confirmed',
  org_invite_created: 'Invitation created',
  org_invite_resent: 'Invitation resent',
  org_invite_withdrawn: 'Invitation withdrawn',
  org_invite_accepted: 'Invitation accepted',
  invite_email_requested: 'Invitation email requested',
  invite_email_accepted: 'Invitation email accepted by provider',
  invite_email_failed: 'Invitation email failed',
  invite_email_unknown: 'Invitation email outcome unknown',
  org_member_added: 'Member added',
  org_member_role_changed: 'Member role changed',
  org_member_removed: 'Member removed',
  org_ownership_transferred_from: 'Ownership transferred from member',
  org_ownership_transferred_to: 'Ownership transferred to member',
  share_link_created: 'Share link created',
  share_link_permissions_changed: 'Share link permissions changed',
  share_link_revoked: 'Share link revoked',
  share_link_expired: 'Share link expired',
  project_guest_accepted: 'Guest access accepted',
  project_guest_binding_changed: 'Guest access changed',
  api_key_created: 'API key created',
  api_key_revoked: 'API key revoked',
  api_session_approved: 'API session approved',
  api_session_denied: 'API session denied',
}

const METHOD_LABELS: Record<string, string> = { password: 'Password', email_otp: 'Email link or code', other: 'Other method', unknown: 'Unknown' }

function stateText(value: Record<string, unknown>) {
  return Object.keys(value).length ? JSON.stringify(value, null, 2) : 'Not recorded'
}

function timestamp(value: string) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' }).format(new Date(value))
}

function AuditEntry({ entry }: { entry: SecurityAuditEvent }) {
  const label = EVENT_LABELS[entry.event_type] ?? entry.event_type.replaceAll('_', ' ')
  const actor = entry.actor_kind === 'system' ? 'System'
    : entry.actor_kind === 'unknown' ? 'Unknown actor'
      : entry.actor_display_name ?? entry.actor_user_id ?? 'Unknown user'
  const target = entry.target_display_name ?? entry.target_email ?? entry.target_user_id ?? entry.resource_id ?? 'Not recorded'
  const method = entry.metadata.authentication_method
  const authenticatedAt = entry.metadata.authenticated_at
  return (
    <li className="rounded-xl border border-border p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-sm font-medium text-foreground">{label}</p>
          <p className="mt-1 break-all text-xs text-muted-foreground">By {actor}</p>
          <p className="mt-1 break-all text-xs text-muted-foreground">Target: {target}</p>
        </div>
        <div className="text-xs text-muted-foreground">
          <time dateTime={entry.occurred_at}>{timestamp(entry.occurred_at)}</time>
          {entry.metadata.historical === true ? (
            <span className="ml-2 rounded-full bg-muted px-2 py-1">Historical</span>
          ) : null}
        </div>
      </div>
      {typeof method === 'string' ? <p className="mt-2 text-xs text-muted-foreground">Authentication method: {METHOD_LABELS[method] ?? 'Unknown'}</p> : null}
      <details className="mt-3 text-xs text-muted-foreground">
        <summary className="cursor-pointer font-medium text-foreground">Event details</summary>
        <dl className="mt-3 space-y-2 break-all">
          <div><dt className="font-medium">Event ID</dt><dd>{entry.id}</dd></div>
          <div><dt className="font-medium">Event type</dt><dd>{entry.event_type}</dd></div>
          <div><dt className="font-medium">Recorded</dt><dd>{timestamp(entry.recorded_at)}</dd></div>
          {entry.event_type === 'org_session_access_started' ? (
            <div><dt className="font-medium">Authenticated</dt><dd>{typeof authenticatedAt === 'string' && Number.isFinite(Date.parse(authenticatedAt)) ? <time dateTime={authenticatedAt}>{timestamp(authenticatedAt)}</time> : 'Unknown'}</dd></div>
          ) : null}
          {entry.project_id ? <div><dt className="font-medium">Project ID</dt><dd>{entry.project_id}</dd></div> : null}
          <div><dt className="font-medium">Before</dt><dd><pre className="whitespace-pre-wrap">{stateText(entry.before_state)}</pre></dd></div>
          <div><dt className="font-medium">After</dt><dd><pre className="whitespace-pre-wrap">{stateText(entry.after_state)}</pre></dd></div>
        </dl>
      </details>
    </li>
  )
}

export function SecurityAuditSettings({ userId, organizationId, allowed }: {
  userId: string
  organizationId: string
  allowed: boolean
}) {
  const [filters, setFilters] = useState<AuditFilters>({ category: 'all', from: '', to: '' })
  const audit = useSecurityAudit(userId, organizationId, allowed, filters)
  if (!allowed) return null
  return (
    <Card className="border border-border shadow-sm">
      <CardHeader>
        <CardTitle className="text-base font-medium">Audit log</CardTitle>
        <p className="text-sm text-muted-foreground">Session access, invitations, and permission changes in this organization.</p>
        <p className="text-xs text-muted-foreground">Earlier history includes only events already recorded. Session access does not mean a new account sign-in. Times use your local timezone.</p>
        {!audit.isPending && !audit.isError ? (
          <p className="text-xs text-muted-foreground">
            {audit.coverageStartedAt ? `Full audit coverage from ${timestamp(audit.coverageStartedAt)}.` : 'Full audit coverage has not been activated yet. Available recorded events are shown below.'}
          </p>
        ) : null}
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-end gap-3">
          <label className="space-y-1 text-xs font-medium">
            <span className="block">Event category</span>
            <select aria-label="Event category" className="h-9 rounded-lg border border-input bg-background px-3 text-sm" value={filters.category} onChange={(event) => setFilters({ ...filters, category: event.target.value as AuditFilters['category'] })}>
              <option value="all">All events</option>
              <option value="authentication">Session access</option>
              <option value="invitation">Invitations</option>
              <option value="permission">Permissions</option>
            </select>
          </label>
          <label className="space-y-1 text-xs font-medium">
            <span className="block">From</span>
            <KyumiInput aria-label="From date" type="date" value={filters.from} onChange={(event) => setFilters({ ...filters, from: event.target.value })} />
          </label>
          <label className="space-y-1 text-xs font-medium">
            <span className="block">Through</span>
            <KyumiInput aria-label="Through date" type="date" value={filters.to} onChange={(event) => setFilters({ ...filters, to: event.target.value })} />
          </label>
          <Button variant="outline" onClick={() => void audit.refetch()} disabled={!audit.validDates || audit.isFetching}>Refresh</Button>
        </div>
        {!audit.validDates ? <p role="alert" className="text-sm text-kyumi-critical-text">Choose an end date on or after the start date.</p> : null}
        {audit.denied ? <p role="alert" className="text-sm text-kyumi-critical-text">You no longer have access to this organization’s audit log.</p> : null}
        {audit.validDates && audit.isPending ? <p role="status" className="text-sm text-muted-foreground">Loading audit log…</p> : null}
        {audit.isError && !audit.denied ? (
          <p role="alert" className="text-sm text-kyumi-critical-text">
            {audit.isFetchNextPageError ? 'Could not load more events. Try again below.' : 'Could not load the audit log. Use Refresh to try again.'}
          </p>
        ) : null}
        {audit.validDates && !audit.isPending && !audit.isError && audit.items.length === 0 ? <p className="text-sm text-muted-foreground">No recorded events match these filters.</p> : null}
        <ul aria-label="Audit events" className="space-y-3">{audit.items.map((entry) => <AuditEntry key={entry.id} entry={entry} />)}</ul>
        {audit.hasNextPage && !audit.denied ? (
          <Button variant="outline" disabled={audit.isFetchingNextPage} onClick={() => void audit.fetchNextPage()}>
            {audit.isFetchingNextPage ? 'Loading…' : 'Show more'}
          </Button>
        ) : null}
      </CardContent>
    </Card>
  )
}
