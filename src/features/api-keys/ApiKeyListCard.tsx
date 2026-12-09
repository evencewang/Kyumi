import { Loader2, Trash2 } from 'lucide-react'
import { toast } from 'sonner'

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { useConfirm } from '@/hooks/use-confirm'
import { cn } from '@/lib/utils'

import type { ApiKey } from './api-keys-runtime-client'
import { apiKeyHint, apiKeyScopeLabel } from './lib/api-key-scopes'
import { useApiKeys, useRevokeApiKey } from './use-api-keys'

const DATE = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric' })
const TIME = new Intl.DateTimeFormat('en', { hour: 'numeric', minute: '2-digit' })
const DATE_TIME = new Intl.DateTimeFormat('en', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
})

function expiryLine(key: ApiKey): string {
  if (key.status === 'expired') return `Expired ${DATE.format(new Date(key.expires_at!))}`
  return key.expires_at ? `Expires ${DATE.format(new Date(key.expires_at))}` : 'Never expires'
}

/** The member's keys, or every member's for the owner. Revoked keys are not listed. */
export function ApiKeyListCard({ organizationId }: { organizationId: string }) {
  const { data, isLoading, error } = useApiKeys(organizationId)
  const revokeKey = useRevokeApiKey(organizationId)
  const confirm = useConfirm()
  const everyMember = data?.includes_every_member ?? false

  const handleRevoke = async (key: ApiKey) => {
    const confirmed = await confirm({
      variant: 'destructive',
      title: `Revoke ${key.name}?`,
      description: 'Anything using it stops working right away.',
      confirmLabel: 'Revoke',
    })
    if (!confirmed) return
    try {
      await revokeKey.mutateAsync(key.id)
      toast.success(`${key.name} revoked`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not revoke the API key.')
    }
  }

  return (
    <Card className="border border-border shadow-sm">
      <CardHeader>
        <CardTitle className="text-base font-medium text-foreground">API keys</CardTitle>
        <p className="text-sm text-muted-foreground">
          {everyMember
            ? 'Every member’s keys in this organization. A key reads as the person who made it.'
            : 'Your keys in this organization. A key reads as you, and only reads.'}
        </p>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <p className="inline-flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading API keys...
          </p>
        ) : error ? (
          <p className="text-sm text-kyumi-critical-text">Could not load API keys.</p>
        ) : !data || data.keys.length === 0 ? (
          <p className="text-sm text-muted-foreground">No API keys yet.</p>
        ) : (
          <div className="space-y-2">
            {data.keys.map((key) => (
              <div key={key.id} className="rounded-xl border border-border bg-background p-3" data-testid={`api-key-${key.id}`}>
                <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="break-words text-sm font-medium text-foreground">{key.name}</span>
                      {key.status === 'expired' ? (
                        <span className="rounded-full bg-kyumi-warning-bg px-2 py-0.5 text-[11px] font-medium text-kyumi-warning-text">
                          Expired
                        </span>
                      ) : null}
                      {everyMember && key.user_name ? (
                        <span className="text-xs text-muted-foreground">{key.user_name}</span>
                      ) : null}
                    </div>
                    <code className="block font-mono text-xs text-muted-foreground">{apiKeyHint(key.token_hint)}</code>
                    <div className="flex flex-wrap gap-1.5">
                      {key.scopes.map((scope) => (
                        <span key={scope} className="rounded-full border border-primary bg-accent px-2 py-0.5 text-[11px] font-medium text-primary">
                          {apiKeyScopeLabel(scope)} — read
                        </span>
                      ))}
                    </div>
                  </div>
                  {key.can_revoke ? (
                    <button
                      type="button"
                      onClick={() => void handleRevoke(key)}
                      disabled={revokeKey.isPending}
                      className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-border px-2.5 text-xs font-medium text-kyumi-critical-text transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:opacity-50"
                      aria-label={`Revoke API key ${key.name}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Revoke
                    </button>
                  ) : null}
                </div>
                <p className="mt-2 text-xs text-muted-foreground">
                  Created {DATE.format(new Date(key.created_at))}
                  {' · '}
                  {key.last_used_at ? `Last used ${DATE_TIME.format(new Date(key.last_used_at))}` : 'Never used'}
                  {' · '}
                  <span className={cn(key.status === 'expired' && 'text-kyumi-warning-text')}>{expiryLine(key)}</span>
                </p>
                {key.session_expires_at ? (
                  <p className="mt-1 text-xs font-medium text-kyumi-resolved">
                    Session active until {TIME.format(new Date(key.session_expires_at))}
                  </p>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  )
}
