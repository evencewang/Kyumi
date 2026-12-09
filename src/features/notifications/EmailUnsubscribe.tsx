import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'

import { Button } from '@/components/ui/button'

import { confirmEmailUnsubscribe, resolveEmailUnsubscribe } from './notifications-runtime-client'
import type { UnsubscribeTarget } from './types'

type State =
  | { kind: 'loading' }
  | { kind: 'ready'; target: UnsubscribeTarget }
  | { kind: 'saving'; target: UnsubscribeTarget }
  | { kind: 'done'; target: UnsubscribeTarget }
  | { kind: 'invalid' }
  | { kind: 'failed'; target: UnsubscribeTarget | null }

function where(target: UnsubscribeTarget): string {
  if (target.scope === 'project' && target.projectName) {
    return ` for ${target.projectName}${target.organizationName ? ` in ${target.organizationName}` : ''}`
  }
  if (target.scope !== 'person' && target.organizationName) return ` in ${target.organizationName}`
  return ''
}

/**
 * The page an email's unsubscribe link opens (OpenSpec change email-notifications). It reads what
 * the link turns off and changes nothing until the reader presses the button, because mail
 * scanners open links before people do.
 */
export function EmailUnsubscribe({ token }: { token: string | null }) {
  const [state, setState] = useState<State>(token ? { kind: 'loading' } : { kind: 'invalid' })

  useEffect(() => {
    if (!token) return
    let cancelled = false
    resolveEmailUnsubscribe(token)
      .then((target) => { if (!cancelled) setState({ kind: 'ready', target }) })
      .catch(() => { if (!cancelled) setState({ kind: 'invalid' }) })
    return () => { cancelled = true }
  }, [token])

  const unsubscribe = (target: UnsubscribeTarget) => {
    if (!token) return
    setState({ kind: 'saving', target })
    confirmEmailUnsubscribe(token)
      .then((done) => setState({ kind: 'done', target: done }))
      .catch(() => setState({ kind: 'failed', target }))
  }

  return (
    <div className="space-y-4 text-sm">
      {state.kind === 'loading' ? <p className="text-muted-foreground">Checking your link…</p> : null}
      {state.kind === 'invalid' ? (
        <>
          <h2 className="text-base font-semibold text-foreground">This link doesn’t work</h2>
          <p className="text-muted-foreground">
            The unsubscribe link is incomplete or no longer valid. You can change every email setting from Kyumi.
          </p>
        </>
      ) : null}
      {state.kind === 'ready' || state.kind === 'saving' || state.kind === 'failed' ? (
        state.target ? (
          <>
            <h2 className="text-base font-semibold text-foreground">Unsubscribe from {state.target.label.toLowerCase()}</h2>
            <p className="text-muted-foreground">
              You will stop getting {state.target.label.toLowerCase()} email{where(state.target)}.
            </p>
            {state.kind === 'failed' ? (
              <p className="text-destructive" role="alert">That didn’t work. Please try again.</p>
            ) : null}
            <Button disabled={state.kind === 'saving'} onClick={() => unsubscribe(state.target!)}>
              {state.kind === 'saving' ? 'Unsubscribing…' : 'Unsubscribe'}
            </Button>
          </>
        ) : null
      ) : null}
      {state.kind === 'done' ? (
        <>
          <h2 className="text-base font-semibold text-foreground">You’re unsubscribed</h2>
          <p className="text-muted-foreground">
            You won’t get {state.target.label.toLowerCase()} email{where(state.target)} anymore.
          </p>
        </>
      ) : null}
      {state.kind !== 'loading' ? (
        <p>
          <Link className="text-primary underline-offset-4 hover:underline" to="/settings?tab=notifications">
            Manage all email settings
          </Link>
        </p>
      ) : null}
    </div>
  )
}
