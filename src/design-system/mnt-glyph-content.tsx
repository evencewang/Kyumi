import type { ReactNode } from 'react'

import type { KyumiMntV19GlyphName } from './mnt-v1.9-inventory'

export const MNT_GLYPH_CONTENT = {
  thread: (
    <path
      d="M1.8 2.4h12.4v8.4H9.1l-3.6 3v-3H1.8zm1.6 1.6v5.2h3.7v1.5l1.8-1.5h3.7V4z"
      fillRule="evenodd"
    />
  ),
  share: (
    <>
      <path
        d="M9.53 2.87a3.6 3.6 0 0 1 5.09 5.09l-1.98 1.98-1.13-1.13 1.98-1.98a2 2 0 0 0-2.83-2.83L8.68 6l-1.13-1.13zM4.55 6.06 5.68 7.2 3.7 9.17A2 2 0 0 0 6.53 12l1.98-1.98 1.13 1.13-1.98 1.98a3.6 3.6 0 0 1-5.09-5.09z"
        fillRule="evenodd"
      />
      <path d="M5.72 9.15 9.15 5.72l1.13 1.13-3.43 3.43z" />
    </>
  ),
  'view-options': (
    <>
      <path d="M1.6 3.3h12.8v1.4H1.6zm0 8h12.8v1.4H1.6z" />
      <circle cx="5.4" cy="4" r="2" />
      <circle cx="10.6" cy="12" r="2" />
    </>
  ),
  'up-rev': <path d="M8 2.1 12.9 7l-1.13 1.13L8.8 5.16V13.9H7.2V5.16L4.23 8.13 3.1 7z" />,
  'view-3d': (
    <>
      <path d="M9.2 2H14v4.8h-1.6V4.73l-3 3-1.13-1.13 3-3H9.2z" />
      <path d="M6.8 14H2V9.2h1.6v2.07l3-3 1.13 1.13-3 3H6.8z" />
    </>
  ),
  'viewer-orbit': (
    <>
      <path
        d="M8 1.2a6.8 6.8 0 1 0 0 13.6A6.8 6.8 0 0 0 8 1.2zm0 1.7a5.1 5.1 0 1 1 0 10.2A5.1 5.1 0 0 1 8 2.9z"
        fillRule="evenodd"
      />
      <ellipse
        cx="8"
        cy="8"
        fill="none"
        rx="6.8"
        ry="2.3"
        stroke="currentColor"
        strokeWidth="1.5"
      />
    </>
  ),
  'viewer-pan': (
    <path d="M8 .9 10.7 3.6H8.9v3.5h3.5V5.3L15.1 8l-2.7 2.7V8.9H8.9v3.5h1.8L8 15.1l-2.7-2.7h1.8V8.9H3.6v1.8L.9 8l2.7-2.7v1.8h3.5V3.6H5.3z" />
  ),
  'viewer-comment': (
    <>
      <path
        d="M8 .8a4.3 4.3 0 0 0-4.3 4.3c0 2.9 4.3 6.8 4.3 6.8s4.3-3.9 4.3-6.8A4.3 4.3 0 0 0 8 .8zm0 2.6a1.7 1.7 0 1 1 0 3.4 1.7 1.7 0 0 1 0-3.4z"
        fillRule="evenodd"
      />
      <path d="M8 11.5 15 13.6 8 15.7 1 13.6z" />
    </>
  ),
  // 01g (approved boards, 4 Oct 2026): the right-click menus' new rows.
  move: (
    <path d="M8 1 10.5 3.5 9.4 4.6 8.8 4v3.2H12l-.6-.6 1.1-1.1L15 8l-2.5 2.5-1.1-1.1.6-.6H8.8V12l.6-.6 1.1 1.1L8 15l-2.5-2.5 1.1-1.1.6.6V8.8H4l.6.6-1.1 1.1L1 8l2.5-2.5 1.1 1.1-.6.6h3.2V4l-.6.6-1.1-1.1z" />
  ),
  path: (
    <path d="M1.5 1.5h4.5v3.2H1.5zM5.8 6.4h4.4v3.2H5.8zm4.2 4.9h4.5v3.2H10zM3.2 4.7h1.2v3.2h1.4v1.2H3.2zm4.5 4.9h1.2v3H10v1.2H7.7z" />
  ),
  fit: (
    <path d="M1.5 1.5h4.5v1.6H3.1V6H1.5zm8.5 0h4.5V6h-1.6V3.1H10zM1.5 10h1.6v2.9H6v1.6H1.5zm11.4 0h1.6v4.5H10v-1.6h2.9z" />
  ),
  reset: (
    <path d="M8 2a6 6 0 1 1-5.66 8l1.5-.55A4.4 4.4 0 1 0 4.6 4.6L6.3 6.3H1.9V1.9l1.56 1.56A5.98 5.98 0 0 1 8 2z" />
  ),
  locate: (
    <>
      <path
        d="M8 2.6a5.4 5.4 0 1 0 0 10.8A5.4 5.4 0 0 0 8 2.6zm0 1.6a3.8 3.8 0 1 1 0 7.6 3.8 3.8 0 0 1 0-7.6z"
        fillRule="evenodd"
      />
      <path d="M7.2.6h1.6v3H7.2zm0 11.8h1.6v3H7.2zM.6 7.2h3v1.6h-3zm11.8 0h3v1.6h-3zM8 6.4a1.6 1.6 0 1 1 0 3.2 1.6 1.6 0 0 1 0-3.2z" />
    </>
  ),
  arrange: (
    <>
      <path d="M5.5 3h9v1.6h-9zm0 4.2h9v1.6h-9zm0 4.2h9V13h-9z" />
      <circle cx="2.4" cy="3.8" r="1.1" />
      <circle cx="2.4" cy="8" r="1.1" />
      <circle cx="2.4" cy="12.2" r="1.1" />
    </>
  ),
} as const satisfies Record<KyumiMntV19GlyphName, ReactNode>
