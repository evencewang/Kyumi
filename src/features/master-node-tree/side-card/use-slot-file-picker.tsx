import { useRef } from 'react'

import type { MasterNodeTreeSlot, MasterNodeTreeSlotFiles } from './use-master-node-tree-slot-files'

const ACCEPT: Record<MasterNodeTreeSlot | 'any', string> = {
  model: '.step,.stp',
  drawing: '.pdf',
  any: '.step,.stp,.pdf',
}

/**
 * One hidden file input for the 2D/3D slots: `open()` picks for either slot
 * (the router's "2D/3D files"), `open(slot)` for that slot (an empty slot, a
 * Replace verb). It stays mounted while the card shows the target, so a
 * file picked after the standing changed still arrives and reads its line
 * in the region, as does a file that fits no slot.
 */
export function useSlotFilePicker(
  slots: MasterNodeTreeSlotFiles | null | undefined,
  /** Runs once a picked file arrives (the file detail goes back to Files, where its line reads). */
  onChosen?: () => void,
) {
  const inputRef = useRef<HTMLInputElement>(null)
  const picked = useRef<MasterNodeTreeSlot | undefined>(undefined)
  const open = (slot?: MasterNodeTreeSlot) => {
    const input = inputRef.current
    if (!input) return
    picked.current = slot
    input.accept = ACCEPT[slot ?? 'any']
    input.click()
  }
  const input = slots ? (
    <input
      aria-hidden="true"
      className="k-mnt-side-card__file-input"
      data-testid="slot-file-input"
      onChange={(event) => {
        const file = event.currentTarget.files?.[0]
        event.currentTarget.value = ''
        if (!file) return
        slots.choose(file, picked.current)
        onChosen?.()
      }}
      ref={inputRef}
      tabIndex={-1}
      type="file"
    />
  ) : null
  return { input, open }
}
