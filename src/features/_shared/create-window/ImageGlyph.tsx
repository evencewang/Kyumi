/**
 * The picture glyph on an image hit, a thumbnail cell and an image file's
 * row. Not in the shipped glyph set and the sheet is locked at v1.9, so it is
 * drawn here; shared (03c-1) so the side card and the create windows draw the
 * same one.
 */
export function ImageGlyph() {
  return (
    <svg aria-hidden="true" fill="currentColor" focusable="false" viewBox="0 0 16 16">
      <path fillRule="evenodd" d="M2.4 2.4h11.2v11.2H2.4zm1.6 1.6v6.1l2.4-2.4 2.4 2.4 1.6-1.6 2.4 2.4V4zm0 8h8v-.6l-2.4-2.4-1.6 1.6-2.4-2.4L4 10.6z" />
      <circle cx="10.6" cy="6" r="1.1" />
    </svg>
  )
}
