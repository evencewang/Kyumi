import { useState } from 'react'
import { Check, Copy } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

/**
 * The new key, shown once. It lives only in the caller's state for as long as
 * this dialog is open; closing drops it, and nothing can show it again.
 */
export function NewApiKeyDialog({
  apiKey,
  keyName,
  onClose,
}: {
  apiKey: string | null
  keyName: string
  onClose: () => void
}) {
  const [copied, setCopied] = useState(false)

  const copy = async () => {
    if (!apiKey) return
    try {
      await navigator.clipboard.writeText(apiKey)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  return (
    <Dialog
      open={apiKey !== null}
      disablePointerDismissal
      onOpenChange={(open) => {
        if (open) return
        setCopied(false)
        onClose()
      }}
    >
      <DialogContent
        className="sm:max-w-lg shadow-2xl"
        overlayClassName="bg-black/60 backdrop-blur-sm supports-backdrop-filter:backdrop-blur-sm"
      >
        <DialogHeader>
          <DialogTitle>Your new API key</DialogTitle>
          <DialogDescription>
            Copy this key now. You won’t be able to see it again.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground">{keyName}</p>
          <div className="flex items-start gap-2 rounded-lg border border-border bg-muted p-2">
            <code className="min-w-0 flex-1 break-all font-mono text-xs text-foreground" data-testid="new-api-key">
              {apiKey}
            </code>
            <Button
              variant="outline"
              size="sm"
              className="h-8 shrink-0 gap-1.5 text-xs"
              onClick={() => void copy()}
              aria-label="Copy API key"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-primary" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? 'Copied' : 'Copy'}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            Each run of a program using this key asks you to approve it in Kyumi; an approval lasts one hour.
          </p>
        </div>
        <DialogFooter>
          <Button
            onClick={() => {
              setCopied(false)
              onClose()
            }}
          >
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
