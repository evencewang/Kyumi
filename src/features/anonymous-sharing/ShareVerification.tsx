import { useState } from 'react'
import { useAuth } from '@/hooks/use-auth'
import { useMutation } from '@tanstack/react-query'
import { confirmShareVerification, requestShareVerification } from './share-api'
import { ShareSignInLink } from './ShareSignInLink'
import type { ShareSession } from './share-types'

export function ShareVerification({ session, onVerified }: { session: ShareSession; onVerified: (token: string, expiresAt: string) => void }) {
  const { user, signOut } = useAuth()
  const leaveAccount = useMutation({ mutationFn: signOut })
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [code, setCode] = useState('')
  const [challenge, setChallenge] = useState<string | null>(null)
  const request = useMutation({ mutationFn: () => requestShareVerification(session, email, name), onSuccess: (result) => setChallenge(result.challenge_id) })
  const confirm = useMutation({ mutationFn: () => confirmShareVerification(session, challenge!, code), onSuccess: (result) => onVerified(result.visitor_token, result.expires_at) })
  if (user) return <section className="space-y-3 rounded-lg border p-4" aria-label="Guest email access">
    <h2 className="font-semibold">Use an invited email</h2>
    <p className="text-sm text-muted-foreground">You are signed in. Sign out before verifying a different email for guest access to this link.</p>
    <button className="rounded border px-3 py-2" disabled={leaveAccount.isPending} onClick={() => leaveAccount.mutate()}>Continue as email guest</button>
    {leaveAccount.error ? <p role="alert">{leaveAccount.error.message}</p> : null}
  </section>
  return <section className="space-y-3 rounded-lg border p-4" aria-label="Verify your email">
    <h2 className="font-semibold">Verify your email</h2>
    <p className="text-sm text-muted-foreground">Use your invited email to open a restricted link. Verification is also required before commenting.</p>
    <form className="space-y-2" onSubmit={(event) => { event.preventDefault(); if (challenge) confirm.mutate(); else request.mutate() }}>
      {challenge ? <><label className="block">Verification code<input autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required className="mt-1 w-full rounded border bg-background p-2" value={code} onChange={(event) => setCode(event.target.value)} /></label><p className="text-sm">Check {email} for your code.</p></> : <>
        <label className="block">Name<input required autoComplete="name" className="mt-1 w-full rounded border bg-background p-2" value={name} onChange={(event) => setName(event.target.value)} /></label>
        <label className="block">Email<input required type="email" autoComplete="email" className="mt-1 w-full rounded border bg-background p-2" value={email} onChange={(event) => setEmail(event.target.value)} /></label>
      </>}
      <button disabled={request.isPending || confirm.isPending} className="rounded border px-3 py-2">{challenge ? 'Verify code' : 'Send verification code'}</button>
      {challenge ? <button type="button" className="ml-3" onClick={() => { setChallenge(null); setCode('') }}>Use another email</button> : null}
      {request.error || confirm.error ? <p role="alert">{(confirm.error ?? request.error)?.message}</p> : null}
    </form>
    <ShareSignInLink capability={session.capability}>Sign in with an account</ShareSignInLink>
  </section>
}
