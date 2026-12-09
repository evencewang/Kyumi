import { useCallback, useState } from 'react'

import { KyumiButton } from '@/components/ui/kyumi-actions'
import {
  KyumiDialog,
  KyumiDialogDescription,
  KyumiDialogTitle,
} from '@/components/ui/kyumi-overlays'
import { KyumiMntDialogContent } from '@/components/ui/kyumi-mnt-overlays'

import type { MasterNodeTreeActionId } from './types'

interface NoticeAwareDefinitionAction {
  action: MasterNodeTreeActionId
  notice: string | null
  execute: () => void
}

export function useMasterNodeTreeDefinitionActionNotice() {
  const [pending, setPending] = useState<NoticeAwareDefinitionAction | null>(null)
  const request = useCallback((input: NoticeAwareDefinitionAction) => {
    if ((input.action === 'move-occurrence'
      || input.action === 'remove-occurrence') && input.notice) {
      setPending(input)
      return
    }
    input.execute()
  }, [])

  return {
    request,
    dialog: (
      <KyumiDialog onOpenChange={(open) => { if (!open) setPending(null) }} open={pending !== null}>
        <KyumiMntDialogContent showCloseButton={false}>
          <KyumiDialogTitle>Update reusable Assembly?</KyumiDialogTitle>
          <KyumiDialogDescription>{pending?.notice}</KyumiDialogDescription>
          <div className="k-mnt-dialog__actions">
            <KyumiButton
              onClick={() => {
                pending?.execute()
                setPending(null)
              }}
              variant="primary"
            >
              Continue
            </KyumiButton>
            <KyumiButton onClick={() => setPending(null)} variant="ghost">
              Cancel
            </KyumiButton>
          </div>
        </KyumiMntDialogContent>
      </KyumiDialog>
    ),
  }
}
