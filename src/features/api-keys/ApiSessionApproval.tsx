import { useEffect } from 'react'
import { CheckCircle2, Clock, KeyRound, Loader2, ShieldAlert, XCircle } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'

import { apiKeyHint, apiKeyScopeLabel, isApiSessionUserCode } from './lib/api-key-scopes'
import { useApiSessionRequest, useDecideApiSession } from './use-api-keys'

const TIME = new Intl.DateTimeFormat('en', { hour: 'numeric', minute: '2-digit' })
const DATE_TIME = new Intl.DateTimeFormat('en', {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
})

/**
 * The page a program's approval link opens (kyumi-app#128). The key's issuer,
 * signed in as usual, approves the run for one hour or denies it. The link names
 * its organization; the page makes it the active one first, because requests
 * carry the active organization.
 */
export function ApiSessionApproval({
  organizationId,
  organizationName,
  userCode,
  isMember,
  activeOrganizationId,
  onActivateOrganization,
}: {
  organizationId: string | null
  organizationName: string | null
  userCode: string | null
  isMember: boolean
  activeOrganizationId: string | null
  onActivateOrganization: (organizationId: string) => void
}) {
  const linkValid = !!organizationId && isApiSessionUserCode(userCode) && isMember
  const active = linkValid && activeOrganizationId === organizationId

  useEffect(() => {
    if (linkValid && organizationId && activeOrganizationId !== organizationId) {
      onActivateOrganization(organizationId)
    }
  }, [activeOrganizationId, linkValid, onActivateOrganization, organizationId])

  const request = useApiSessionRequest(active ? organizationId : null, active ? userCode : null)
  const decide = useDecideApiSession(organizationId, userCode)

  const handleDecision = async (approve: boolean) => {
    try {
      await decide.mutateAsync(approve)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not record your decision.')
      void request.refetch()
    }
  }

  let body
  if (!linkValid || request.isError) {
    body = (
      <Outcome icon={ShieldAlert} tone="muted" title="This approval link isn’t valid for your account.">
        Only the person who made the API key can approve its sessions, signed in to that key’s organization.
      </Outcome>
    )
  } else if (!active || request.isLoading || !request.data) {
    body = (
      <p className="inline-flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />
        Loading the request...
      </p>
    )
  } else if (request.data.status === 'approved') {
    body = (
      <Outcome icon={CheckCircle2} tone="resolved" title={`Approved until ${TIME.format(new Date(request.data.expires_at!))}.`}>
        You can close this tab. The program can read Kyumi as you until then.
      </Outcome>
    )
  } else if (request.data.status === 'denied') {
    body = (
      <Outcome icon={XCircle} tone="muted" title="Denied.">
        The program can’t use this session.
      </Outcome>
    )
  } else if (request.data.status === 'expired') {
    body = (
      <Outcome icon={Clock} tone="muted" title="This request has expired.">
        Start again from your program.
      </Outcome>
    )
  } else {
    const data = request.data
    body = (
      <div className="space-y-4">
        <p className="text-sm text-foreground">
          A program is asking to read Kyumi as you{organizationName ? ` in ${organizationName}` : ''} for one hour.
        </p>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
          <dt className="text-muted-foreground">Key</dt>
          <dd className="min-w-0">
            <span className="font-medium text-foreground">{data.key_name}</span>{' '}
            <code className="font-mono text-xs text-muted-foreground">{apiKeyHint(data.key_hint)}</code>
          </dd>
          <dt className="text-muted-foreground">Permissions</dt>
          <dd className="text-foreground">{data.scopes.map((scope) => `${apiKeyScopeLabel(scope)} — read`).join(', ')}</dd>
          <dt className="text-muted-foreground">Code</dt>
          <dd>
            <code className="rounded-md bg-muted px-2 py-0.5 font-mono text-base font-semibold tracking-wider text-foreground" data-testid="api-session-code">
              {data.user_code}
            </code>
            <p className="mt-1 text-xs text-muted-foreground">Check this matches what your program shows.</p>
          </dd>
          <dt className="text-muted-foreground">Requested</dt>
          <dd className="break-words text-foreground">
            {DATE_TIME.format(new Date(data.requested_at))}
            {data.requested_ip ? ` from ${data.requested_ip}` : ''}
            {data.requested_user_agent ? (
              <span className="block text-xs text-muted-foreground">{data.requested_user_agent}</span>
            ) : null}
          </dd>
        </dl>
        <p className="rounded-lg bg-kyumi-warning-bg px-3 py-2 text-xs text-kyumi-warning-text">
          Only approve if you started this yourself just now.
        </p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" disabled={decide.isPending} onClick={() => void handleDecision(false)}>
            Deny
          </Button>
          <Button disabled={decide.isPending} onClick={() => void handleDecision(true)} className="gap-1.5">
            {decide.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />}
            Approve for 1 hour
          </Button>
        </div>
      </div>
    )
  }

  return (
    <Card className="border border-border shadow-sm">
      <CardHeader>
        <CardTitle className="text-base font-medium text-foreground">Approve API access</CardTitle>
      </CardHeader>
      <CardContent>{body}</CardContent>
    </Card>
  )
}

function Outcome({
  icon: Icon,
  tone,
  title,
  children,
}: {
  icon: typeof CheckCircle2
  tone: 'resolved' | 'muted'
  title: string
  children: React.ReactNode
}) {
  return (
    <div className="flex items-start gap-3">
      <Icon className={tone === 'resolved' ? 'mt-0.5 h-5 w-5 shrink-0 text-kyumi-resolved' : 'mt-0.5 h-5 w-5 shrink-0 text-muted-foreground'} />
      <div className="space-y-1">
        <p className="text-sm font-medium text-foreground" role="status">{title}</p>
        <p className="text-sm text-muted-foreground">{children}</p>
      </div>
    </div>
  )
}
