import { useEffect } from 'react'
import { useLocation } from 'react-router-dom'

import { trackPageview } from '@/lib/analytics'

import { setActiveTimePage } from './active-time-tracking'

/** One page view per route path change; a query- or fragment-only change (a tree selection, the
 * share link's capability) sends none. Waits for `ready` (the session and the memberships read),
 * so a load's first page view is not sent under an identity the session is about to replace, nor
 * before its organization is known. Active time follows the path at once: the page does not
 * depend on who is signed in (refine-product-analytics D2, D4). */
export function usePageviews(ready = true): void {
  const { pathname } = useLocation()
  useEffect(() => {
    setActiveTimePage(pathname)
  }, [pathname])
  useEffect(() => {
    if (ready) trackPageview(pathname)
  }, [pathname, ready])
}
