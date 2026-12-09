import { useId, useRef } from 'react'
import { AlertCircle } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { DisabledReasonTooltip } from '@/features/_shared'
import type { MasterNodeTreeViewerModelUpload } from '@/features/master-node-tree'

/**
 * The no-model state (39 F3A, PK24 A, 49 13A, 49 14A; frame-states board 2; card 4.3b): no module is mounted, and the
 * app's own empty state fills the viewer's place. "Add a STEP file" runs the node's model upload while the node takes
 * files, and is dead with the side card's reason when the revision is frozen or locked. While it uploads, the model
 * slot's words stand under the button (62.32 B).
 */
export function WorkspaceNoModelState({ upload }: { upload: MasterNodeTreeViewerModelUpload | null }) {
  const input = useRef<HTMLInputElement>(null)
  const live = upload?.enabled === true && !upload.busy
  const reason = upload && !upload.enabled ? upload.reason ?? undefined : undefined
  const busy = upload?.enabled === true && upload.busy
  const line = upload?.enabled ? upload.line : null
  const lineId = useId()
  return (
    <div
      className="flex flex-1 flex-col items-center justify-center gap-4 bg-[var(--k-bg-canvas)]"
      data-testid="viewer-no-model"
    >
      <div className="flex h-16 w-16 items-center justify-center rounded-2xl border-2 border-dashed border-[var(--k-border-strong)]">
        <AlertCircle className="h-7 w-7 text-[var(--k-text-tertiary)]" />
      </div>
      <div className="text-center">
        <p className="text-sm font-medium text-[var(--k-text-primary)]">No 3D model available</p>
        <p className="mt-1 text-xs text-[var(--k-text-tertiary)]">
          Upload a STEP model to enable the 3D viewer.
        </p>
      </div>
      <div className="flex flex-col items-center gap-2">
        {/* The file authority is in the upload's own standing (the side card's), so the button needs no guard of its own. */}
        <DisabledReasonTooltip reason={live ? undefined : reason}>
          <Button
            type="button"
            onClick={() => { if (live) input.current?.click() }}
            disabled={!live}
            aria-disabled={!live || undefined}
            aria-busy={busy || undefined}
            aria-describedby={line ? lineId : undefined}
            className="k-button k-button--primary k-button--lg"
          >
            Add a STEP file
          </Button>
        </DisabledReasonTooltip>
        {/* While the STEP uploads, the model slot's own words (62.32 B): "Uploading · N%", then "Adding…". */}
        {line ? (
          <p className="text-xs text-[var(--k-text-tertiary)]" data-testid="viewer-no-model-upload-line" id={lineId}>
            {line}
          </p>
        ) : null}
      </div>
      <input
        accept=".step,.stp"
        aria-hidden="true"
        className="hidden"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          // A pick that lands after the button went dead goes to the upload too, which sends nothing and says why.
          if (file) upload?.choose?.(file)
        }}
        ref={input}
        tabIndex={-1}
        type="file"
      />
    </div>
  )
}
