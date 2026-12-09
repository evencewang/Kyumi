import { useState } from 'react'

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

import type { CreatedApiKey } from './api-keys-runtime-client'
import { ApiKeyListCard } from './ApiKeyListCard'
import { CreateApiKeyCard } from './CreateApiKeyCard'
import { NewApiKeyDialog } from './NewApiKeyDialog'

/**
 * Settings → API keys (kyumi-app#128): the list, the create form, how to use a
 * key, and the dialog that shows a new key once.
 */
export function ApiKeysSettings({ organizationId }: { organizationId: string }) {
  // The new key, held only while its dialog is open.
  const [created, setCreated] = useState<{ key: string; name: string } | null>(null)

  return (
    <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
      <ApiKeyListCard organizationId={organizationId} />
      <div className="space-y-6">
        <CreateApiKeyCard
          organizationId={organizationId}
          onCreated={(key: CreatedApiKey) => setCreated({ key: key.key, name: key.name })}
        />
        <UsingApiKeysCard />
      </div>
      <NewApiKeyDialog
        apiKey={created?.key ?? null}
        keyName={created?.name ?? ''}
        onClose={() => setCreated(null)}
      />
    </div>
  )
}

function UsingApiKeysCard() {
  const base = getBackendApiBaseUrl()
  const steps = [
    {
      text: 'Start a session. The answer has a session token, a code and an approval link.',
      code: `curl -X POST \\\n  ${base}/api-sessions \\\n  -H "Authorization: Bearer <key>"`,
    },
    {
      text: 'Open the link, check the code matches, and approve. The session lasts one hour.',
      code: null,
    },
    {
      text: 'Send both with every request.',
      code: `curl ${base}/projects \\\n  -H "Authorization: Bearer <key>" \\\n  -H "X-Kyumi-Api-Session: <token>"`,
    },
  ]

  return (
    <Card className="border border-border shadow-sm">
      <CardHeader>
        <CardTitle className="text-base font-medium text-foreground">Using a key</CardTitle>
      </CardHeader>
      <CardContent>
        <ol className="space-y-3">
          {steps.map((step, index) => (
            <li key={step.text} className="space-y-1.5">
              <p className="text-xs text-foreground">
                <span className="font-medium">{index + 1}.</span> {step.text}
              </p>
              {step.code ? (
                <pre className="overflow-x-auto rounded-lg bg-muted px-2 py-1.5 font-mono text-[11px] text-muted-foreground">
                  {step.code}
                </pre>
              ) : null}
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  )
}
