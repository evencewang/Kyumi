/**
 * The glyphs the side card draws itself, lifted from the MNT Side Card v2
 * frames. None is in the shipped glyph set, and the sheet is locked at v1.9,
 * so they stay local to the side card like the kind glyphs.
 */

/**
 * The archive glyph on the Issues head's Archived button (R127): the
 * prototype's lid bar over a box with a short slot.
 */
export function ArchiveGlyph() {
  return (
    <svg aria-hidden="true" fill="currentColor" focusable="false" viewBox="0 0 16 16">
      <path d="M1.6 2.2h12.8v3.1H1.6z" />
      <path fillRule="evenodd" d="M2.6 6.1h10.8v8.1H2.6zm1.6 1.6v4.9h7.6V7.7z" />
      <path d="M6.1 9.1h3.8v1.4H6.1z" />
    </svg>
  )
}

// The picture glyph lives in the shared kernel (03c-1); re-exported so no caller moves.
export { ImageGlyph } from '@/features/_shared'

/** The pin glyph, the one seated on the tiles' corner mark. */
export function PinGlyph() {
  return (
    <svg aria-hidden="true" fill="currentColor" focusable="false" viewBox="0 0 16 16">
      <path fillRule="evenodd" d="M8 1.4a4.3 4.3 0 0 0-4.3 4.3c0 3.1 4.3 8.9 4.3 8.9s4.3-5.8 4.3-8.9A4.3 4.3 0 0 0 8 1.4zm0 2.5a1.85 1.85 0 1 1 0 3.7 1.85 1.85 0 0 1 0-3.7z" />
    </svg>
  )
}

/**
 * A scrapped task's ⊗ (§2.10, H:1040-1062): the prototype's ringed cross,
 * which the shipped glyph set does not hold either.
 */
export function TaskScrappedGlyph() {
  return (
    <svg aria-hidden="true" fill="currentColor" focusable="false" viewBox="0 0 16 16">
      <path fillRule="evenodd" d="M8 1.2a6.8 6.8 0 1 0 0 13.6A6.8 6.8 0 0 0 8 1.2zm0 1.7a5.1 5.1 0 1 1 0 10.2A5.1 5.1 0 0 1 8 2.9z" />
      <path d="M5.9 4.9 8 7l2.1-2.1 1.2 1.2L9.2 8.2l2.1 2.1-1.2 1.2L8 9.4l-2.1 2.1-1.2-1.2 2.1-2.1-2.1-2.1z" />
    </svg>
  )
}

/**
 * Replace: two arrows swapping places (R341). Download's own arrow into a
 * tray said the opposite of what Replace does, and the locked v1.9 set has
 * no swap, so the side card draws its own as it draws the picture and the
 * pin.
 */
export function SwapGlyph() {
  return (
    <svg aria-hidden="true" fill="currentColor" focusable="false" viewBox="0 0 16 16">
      <path d="M2 4.25h8.5V2.4L14.4 5 10.5 7.6V5.75H2z" />
      <path d="M14 10.25H5.5V8.4L1.6 11l3.9 2.6V11.75H14z" />
    </svg>
  )
}
