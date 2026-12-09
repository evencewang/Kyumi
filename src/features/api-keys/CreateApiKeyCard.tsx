import { useId, useState } from 'react'
import { KeyRound, Loader2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { DatePicker } from '@/components/ui/date-picker'
import { Input } from '@/components/ui/input'
import { KyumiCheckbox } from '@/components/ui/kyumi-forms'

import type { CreatedApiKey } from './api-keys-runtime-client'
import {
  API_KEY_EXPIRY_CHOICES,
  DEFAULT_API_KEY_EXPIRY,
  isApiKeyExpiryChoice,
  readApiKeyExpiry,
  type ApiKeyExpiryChoice,
} from './lib/api-key-expiry'
import { API_KEY_SCOPES, type ApiKeyScope } from './lib/api-key-scopes'
import { useCreateApiKey } from './use-api-keys'

const NAME_MAX_LENGTH = 80

/**
 * "Create API key": a name, the read permissions, and when it stops working.
 * None of them changes after the key is made.
 */
export function CreateApiKeyCard({
  organizationId,
  onCreated,
}: {
  organizationId: string
  onCreated: (created: CreatedApiKey) => void
}) {
  const id = useId()
  const createKey = useCreateApiKey(organizationId)
  const [name, setName] = useState('')
  const [scopes, setScopes] = useState<ReadonlySet<ApiKeyScope>>(new Set())
  const [expiry, setExpiry] = useState<ApiKeyExpiryChoice>(DEFAULT_API_KEY_EXPIRY)
  const [customDate, setCustomDate] = useState('')
  const [error, setError] = useState<string | null>(null)
  const busy = createKey.isPending

  const handleCreate = async () => {
    const trimmed = name.trim()
    if (!trimmed) return setError('Name the key.')
    if (trimmed.length > NAME_MAX_LENGTH) return setError(`Keep the name to ${NAME_MAX_LENGTH} characters.`)
    if (scopes.size === 0) return setError('Choose at least one permission.')
    const reading = readApiKeyExpiry(expiry, customDate)
    if (!reading.ok) return setError(reading.error)
    setError(null)
    try {
      const created = await createKey.mutateAsync({
        name: trimmed,
        scopes: API_KEY_SCOPES.map((item) => item.value).filter((scope) => scopes.has(scope)),
        expiresAt: reading.expiresAt,
      })
      setName('')
      setScopes(new Set())
      setExpiry(DEFAULT_API_KEY_EXPIRY)
      setCustomDate('')
      onCreated(created)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the API key.')
    }
  }

  return (
    <Card className="border border-border shadow-sm">
      <CardHeader>
        <CardTitle className="text-base font-medium text-foreground">Create API key</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted-foreground" htmlFor={`${id}-name`}>
              Name
            </label>
            <Input
              id={`${id}-name`}
              value={name}
              disabled={busy}
              maxLength={NAME_MAX_LENGTH}
              placeholder="e.g. ERP sync"
              onChange={(event) => {
                setName(event.target.value)
                setError(null)
              }}
            />
          </div>

          <fieldset className="space-y-2" disabled={busy}>
            <legend className="text-xs font-medium text-muted-foreground">Permissions</legend>
            {API_KEY_SCOPES.map((scope) => (
              <div key={scope.value}>
                <KyumiCheckbox
                  checked={scopes.has(scope.value)}
                  disabled={busy}
                  label={`${scope.label} — read`}
                  onCheckedChange={(checked) => {
                    setScopes((current) => {
                      const next = new Set(current)
                      if (checked) next.add(scope.value)
                      else next.delete(scope.value)
                      return next
                    })
                    setError(null)
                  }}
                />
                <p className="ml-7 text-xs text-muted-foreground">{scope.description}</p>
              </div>
            ))}
            <p className="text-xs text-muted-foreground">Permissions can’t be changed after the key is made.</p>
          </fieldset>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted-foreground" htmlFor={`${id}-expiry`}>
              Expires
            </label>
            <select
              id={`${id}-expiry`}
              className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-input/30"
              disabled={busy}
              value={expiry}
              onChange={(event) => {
                if (isApiKeyExpiryChoice(event.target.value)) setExpiry(event.target.value)
                setError(null)
              }}
            >
              {API_KEY_EXPIRY_CHOICES.map((choice) => (
                <option key={choice.value} value={choice.value}>{choice.label}</option>
              ))}
            </select>
            {expiry === 'custom' ? (
              <DatePicker
                aria-label="Expiry date"
                disabled={busy}
                placeholder="Choose a date"
                value={customDate}
                onChange={(next) => {
                  setCustomDate(next)
                  setError(null)
                }}
              />
            ) : null}
            {expiry === 'never' ? (
              <p className="text-xs text-muted-foreground">This key works until it is revoked.</p>
            ) : null}
          </div>

          {error ? <p className="text-xs text-kyumi-critical-text" role="alert">{error}</p> : null}

          <Button onClick={() => void handleCreate()} disabled={busy} className="w-full gap-1.5">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />}
            Create API key
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}
