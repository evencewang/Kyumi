import { useId, type ReactNode } from 'react'

import './auth-card.css'

/**
 * The card of the signed-out screens and the organisation step (R303): the
 * mnt-v1.9 compact recipe, centred on the canvas without the app shell,
 * filling the width at phone size inside the 16 px gutter.
 */
export function AuthCard({
  title,
  subtitle,
  children,
  after,
}: {
  title: ReactNode
  /** One line under the title (the invite page's "Invited by <name>", R303). */
  subtitle?: ReactNode
  children: ReactNode
  /** Drawn under the card, outside it (the dev quick sign-in). */
  after?: ReactNode
}) {
  const titleId = useId()

  return (
    <main className="k-auth-page">
      <div className="k-auth-page__column">
        <section aria-labelledby={titleId} className="k-mnt-v1-9 k-mnt-compact-dialog k-dialog">
          <header className="k-mnt-compact-dialog__header">
            <h1 className="k-mnt-compact-dialog__title" id={titleId}>{title}</h1>
            {subtitle ? <p className="k-mnt-compact-dialog__subtitle">{subtitle}</p> : null}
          </header>
          {children}
        </section>
        {after}
      </div>
    </main>
  )
}
