import { useState } from 'react'

import {
  KyumiDialog,
  KyumiDialogTitle,
} from '@/components/ui/kyumi-overlays'
import { KyumiMntDialogContent } from '@/components/ui/kyumi-mnt-overlays'

import { LEGAL_DOCUMENTS, type LegalDocumentKey } from './lib/legal-documents'
import { LEGAL_VERSION } from './lib/legal'
import './auth-card.css'

/**
 * Holds which agreement is open. `open` goes to every link; `dialog` is drawn
 * once by the page.
 */
export function useLegalDialog() {
  const [openKey, setOpenKey] = useState<LegalDocumentKey | null>(null)
  // The last document stays drawn while the dialog closes, so it fades out whole.
  const [shownKey, setShownKey] = useState<LegalDocumentKey>('terms')

  const open = (key: LegalDocumentKey) => {
    setShownKey(key)
    setOpenKey(key)
  }
  const document = LEGAL_DOCUMENTS[shownKey]

  const dialog = (
    <KyumiDialog onOpenChange={(next) => { if (!next) setOpenKey(null) }} open={openKey !== null}>
      <KyumiMntDialogContent className="k-mnt-compact-dialog k-legal-dialog">
        <header className="k-mnt-compact-dialog__header">
          <KyumiDialogTitle className="k-mnt-compact-dialog__title">{document.title}</KyumiDialogTitle>
          <p className="k-mnt-compact-dialog__subtitle">Version {LEGAL_VERSION}</p>
        </header>
        <div className="k-mnt-compact-dialog__body k-legal-dialog__body">
          {document.sections.map((section) => (
            <section key={section.heading}>
              <h3 className="k-legal-dialog__heading">{section.heading}</h3>
              {section.body.map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
            </section>
          ))}
        </div>
      </KyumiMntDialogContent>
    </KyumiDialog>
  )

  return { open, dialog }
}
