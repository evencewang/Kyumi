import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '@/hooks/use-auth'
import { acceptProjectShare, readShareEntry } from './share-api'
import { clearShareReturn, readShareReturn, rememberShareReturn, shareCapability, shareSignInUrl } from './share-location'
import { ShareSignInLink } from './ShareSignInLink'
import type { AcceptedProjectShare, ShareEntry } from './share-types'

function ProjectInvitation({ capability, audience, onAccepted }: { capability: string; audience: ShareEntry['audience']; onAccepted: (share: AcceptedProjectShare) => Promise<void> }) {
  const { user, isLoading } = useAuth()
  const navigate = useNavigate()
  const [error, setError] = useState<Error | null>(null)
  const [attempt, setAttempt] = useState(0)
  const pending = useRef<{ attempt: number; promise: Promise<AcceptedProjectShare> } | null>(null)
  const accepted = useRef(onAccepted)
  useEffect(() => { accepted.current = onAccepted }, [onAccepted])
  useEffect(() => {
    if (user || isLoading) return
    // Keep the private capability out of login URLs and skip an extra landing-page click.
    let active = true
    void Promise.resolve().then(() => {
      if (!active) return
      rememberShareReturn(capability)
      return navigate(shareSignInUrl(), { replace: true, state: { redirectTo: '/shared' } })
    }).catch(() => {
      if (active) setError(new Error('Allow session storage in this browser to continue with this link.'))
    })
    return () => { active = false }
  }, [attempt, capability, isLoading, navigate, user])
  useEffect(() => {
    if (!user?.id || isLoading) return
    let active = true
    // Reattach to the same idempotent acceptance during StrictMode's effect
    // replay; only the mounted identity may navigate or show its result.
    if (pending.current?.attempt !== attempt) pending.current = { attempt, promise: acceptProjectShare(capability) }
    void pending.current.promise.then(async (share) => { if (active) await accepted.current(share) }).catch((failure: unknown) => {
      if (active) setError(failure instanceof Error ? failure : new Error('Could not open this project.'))
    })
    return () => { active = false }
  }, [attempt, capability, isLoading, user?.id])
  return <main className="mx-auto max-w-md space-y-4 p-8">
    <h1 className="text-xl font-semibold">{error ? 'Could not open shared link' : 'Opening shared link…'}</h1>
    {error ? <>
        <p role="alert">{error.message}</p>
        <button className="rounded border px-3 py-2" onClick={() => { setError(null); setAttempt(attempt + 1) }}>Try again</button>
        {user ? <ShareSignInLink capability={capability} switchAccount>Sign in with another account</ShareSignInLink> : null}
        {audience === 'restricted' && user ? <p className="text-sm text-muted-foreground">Use the email this link was shared with.</p> : null}
      </> : <p role="status" className="text-sm text-muted-foreground">{!user && !isLoading ? 'Taking you to sign in…' : 'Checking access…'}</p>}
  </main>
}

export function SharedLinkEntry({ legacy, onAccepted }: { legacy: ReactNode; onAccepted: (share: AcceptedProjectShare) => Promise<void> }) {
  const { user } = useAuth()
  const location = useLocation()
  const navigate = useNavigate()
  const [returned] = useState(() => location.hash ? '' : readShareReturn())
  const capability = location.hash ? shareCapability(location.hash) : returned
  useEffect(() => {
    if (!location.hash && returned) void navigate(`/shared#${encodeURIComponent(returned)}`, { replace: true })
    // Consume only after this router observes the fragment, never before navigation.
    else if (capability) clearShareReturn(capability)
  }, [capability, location.hash, navigate, returned])
  const entry = useQuery({
    queryKey: ['share-link-entry', capability], meta: { organizationIndependent: true },
    queryFn: ({ signal }) => readShareEntry(capability, signal), enabled: Boolean(capability), retry: false,
  })
  // Finish restoration before acceptance can navigate away from this route.
  if (!location.hash && returned) return <main className="p-8" role="status">Opening shared link…</main>
  if (!capability) return <main className="p-8"><h1>This shared link is incomplete.</h1><p>Ask the sender for the full link.</p></main>
  if (entry.isPending) return <main className="p-8" role="status">Opening shared link…</main>
  if (entry.error) return <main className="p-8"><h1>This shared link is unavailable.</h1><p role="alert">{entry.error.message}</p></main>
  return entry.data.access_mode === 'project_guest'
    ? <ProjectInvitation key={`${capability}:${user?.id ?? ''}`} capability={capability} audience={entry.data.audience} onAccepted={onAccepted} />
    : <>{legacy}</>
}
