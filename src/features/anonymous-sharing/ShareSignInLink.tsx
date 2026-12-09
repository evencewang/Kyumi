import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '@/hooks/use-auth'
import { rememberShareReturn, shareSignInUrl } from './share-location'

export function ShareSignInLink({ capability, children, switchAccount = false }: { capability: string; children: string; switchAccount?: boolean }) {
  const { signOut } = useAuth()
  const navigate = useNavigate()
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const changeAccount = async () => {
    setPending(true); setError(null)
    try { rememberShareReturn(capability); await signOut(); void navigate(shareSignInUrl(), { state: { redirectTo: '/shared' } }) }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not sign out. Please try again.') }
    finally { setPending(false) }
  }
  if (switchAccount) return <><button className="underline" disabled={pending} onClick={() => { void changeAccount() }}>{children}</button>{error ? <p role="alert">{error}</p> : null}</>
  return <Link className="underline" to={shareSignInUrl()} state={{ redirectTo: '/shared' }} onClick={() => rememberShareReturn(capability)}>{children}</Link>
}
