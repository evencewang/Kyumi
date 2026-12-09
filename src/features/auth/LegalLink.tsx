import type { ReactNode } from 'react'

import { LEGAL_DOCUMENTS, type LegalDocumentKey } from './lib/legal-documents'
import './auth-card.css'

/** A link-looking button that opens one agreement in the sign-up dialog. */
export function LegalLink({
  document,
  onOpen,
  children,
}: {
  document: LegalDocumentKey
  onOpen: (document: LegalDocumentKey) => void
  children?: ReactNode
}) {
  return (
    <button className="k-auth-legal-link" onClick={() => onOpen(document)} type="button">
      {children ?? LEGAL_DOCUMENTS[document].title}
    </button>
  )
}
