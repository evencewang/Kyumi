import type { ReactNode, SVGProps } from 'react'

import { cn } from '@/lib/utils'

import type { KyumiGlyphName } from './inventory'
import { MNT_GLYPH_CONTENT } from './mnt-glyph-content'

const GLYPH_CONTENT = {
  project: <path d="M8 1.3 15 7.1l-1 1.2-1-.85V14.3H9.7V9.6H6.3v4.7H3V7.45l-1 .85L1 7.1zM6.6 13h2.8V9.4H6.6z" />,
  assembly: <path fillRule="evenodd" d="M8 .9 1.6 4.6v6.8L8 15.1l6.4-3.7V4.6zm0 1.85 4.5 2.6L8 7.95 3.5 5.35zM3.1 6.65l4.15 2.4v4.75L3.1 11.4zm5.65 7.15V9.05l4.15-2.4v4.75z" />,
  part: <path fillRule="evenodd" d="M2.4 3.6 8 1.1l5.6 2.5v8.8L8 14.9l-5.6-2.5zm1.6 1.1v6.6L8 13.15l4-1.85V4.7L8 2.85z" />,
  drawing: <path fillRule="evenodd" d="M3 1.4h6.1L13 5.3v9.3H3zm1.6 1.6v10h6.8V6.5H8.3V3zm5.3.75V4.9h1.15z" />,
  requirement: <path fillRule="evenodd" d="M2.3 2.3h11.4v11.4H2.3zm1.6 1.6v8.2h8.2V3.9zM11.1 5.75 12.25 6.9l-4.7 4.7-3.1-3.1L5.6 7.35l1.95 1.95z" />,
  folder: <path d="M1.4 2.9h4.5l1.5 1.7h7.2v8.5H1.4z" />,
  home: <path d="M8 1.3 15 7.1l-1 1.2-1-.85V14.3H9.7V9.6H6.3v4.7H3V7.45l-1 .85L1 7.1z" />,
  queue: <path fillRule="evenodd" d="M1.6 2.6h12.8v2.2H1.6zm0 4.3h12.8v2.2H1.6zm0 4.3h12.8v2.2H1.6z" />,
  search: <path fillRule="evenodd" d="M7.1 1.4a5.7 5.7 0 1 0 3.42 10.26l3.34 3.34L15 13.86l-3.34-3.34A5.7 5.7 0 0 0 7.1 1.4zm0 1.6a4.1 4.1 0 1 1 0 8.2 4.1 4.1 0 0 1 0-8.2z" />,
  plus: <path d="M7.2 2.4h1.6v4.8h4.8v1.6H8.8v4.8H7.2V8.8H2.4V7.2h4.8z" />,
  more: <><circle cx="3.4" cy="8" r="1.45" /><circle cx="8" cy="8" r="1.45" /><circle cx="12.6" cy="8" r="1.45" /></>,
  chevron: <path d="M6.2 3.4 5.1 4.5 8.6 8l-3.5 3.5 1.1 1.1L10.8 8z" />,
  close: <path d="M4.4 3.3 8 6.9l3.6-3.6 1.1 1.1L9.1 8l3.6 3.6-1.1 1.1L8 9.1l-3.6 3.6-1.1-1.1L6.9 8 3.3 4.4z" />,
  collapse: <path fillRule="evenodd" d="M1.5 2.2h13v11.6h-13zm1.6 1.6v8.4h3.1V3.8zm4.7 0v8.4h5.6V3.8z" />,
  check: <path d="M6.2 11.35 2.9 8.05l1.15-1.15L6.2 9.05l5.75-5.75 1.15 1.15z" />,
  attach: <path d="M9.6 2.6a3 3 0 0 1 4.25 4.25l-6 6a4.4 4.4 0 0 1-6.2-6.2l5.6-5.6L8.3 2.1 2.7 7.7a2.9 2.9 0 0 0 4.1 4.1l6-6a1.5 1.5 0 0 0-2.15-2.15L4.7 8.9 3.65 7.85z" />,
  send: <path d="M1.6 14.4 15 8 1.6 1.6l2.1 5.15 6.5.85-6.5.85z" />,
  markup: <path d="M11.1 1.6 14.4 4.9 5.6 13.7 1.3 14.7l1-4.3zM3.4 11.2 3 13l1.8-.4z" />,
  measure: <path fillRule="evenodd" d="M1.2 10.4 10.4 1.2l4.4 4.4-9.2 9.2zm2.1 0 2.3 2.3 7.1-7.1-2.3-2.3z" />,
  trash: <path fillRule="evenodd" d="M6.2 1.4h3.6v1.3h3.5v1.6h-1v9.1a1.2 1.2 0 0 1-1.2 1.2H4.9a1.2 1.2 0 0 1-1.2-1.2V4.3h-1V2.7h3.5zm-.9 2.9V13h5.4V4.3z" />,
  orbit: <><circle cx="8" cy="8" r="5.25" fill="none" stroke="currentColor" strokeWidth="1.5" /><circle cx="8" cy="2.75" r="1.9" /></>,
  pan: <><path d="M7.25 1.5h1.5v13h-1.5z" /><path d="M1.5 7.25h13v1.5h-13z" /></>,
  import: <><path d="M7.2 1.4h1.6V7h2.6L8 10.9 4.6 7h2.6z" /><path d="M2.2 11.1h1.6V13h8.4v-1.9h1.6v3.5H2.2z" /></>,
  invite: <><circle cx="5.6" cy="4.3" r="2.8" /><path d="M5.6 8.2c2.15 0 4 1.3 4.6 3.25H.6C1.2 9.5 3.45 8.2 5.6 8.2z" /><path d="M12.05 9.1h1.5v1.55h1.55v1.5h-1.55v1.55h-1.5v-1.55H10.5v-1.5h1.55z" /></>,
  connector: <><circle cx="3.6" cy="3.6" r="2.2" /><circle cx="12.4" cy="12.4" r="2.2" /><path d="M5.72 4.58 11.42 10.28 10.28 11.42 4.58 5.72z" /></>,
  help: <><path fillRule="evenodd" d="M8 1.1a6.9 6.9 0 1 0 0 13.8A6.9 6.9 0 0 0 8 1.1zm0 1.6a5.3 5.3 0 1 1 0 10.6 5.3 5.3 0 0 1 0-10.6z" /><path d="M6.5 6.45c.15-.8.7-1.25 1.45-1.25.8 0 1.3.45 1.3 1.15 0 1.2-2.1 1.35-2.1 2.95h1.5c0-.95 2.15-1.15 2.15-3.05 0-1.45-1.15-2.4-2.8-2.4-1.6 0-2.75.95-3.1 2.3zM8 10.4a1 1 0 1 1 0 2 1 1 0 0 1 0-2z" /></>,
  lightning: <path d="M9.7 1.2 3.4 9.1H7l-1.3 5.7 6.9-8.4H8.7z" />,
  recent: <><path fillRule="evenodd" d="M8 1.1a6.9 6.9 0 1 0 0 13.8A6.9 6.9 0 0 0 8 1.1zm0 1.6a5.3 5.3 0 1 1 0 10.6 5.3 5.3 0 0 1 0-10.6z" /><path d="M7.25 4.3h1.5v3.75l2.65 1.55-.75 1.3-3.4-1.98z" /></>,
  workspace: <path fillRule="evenodd" d="M2.2 1.4h7.2v13.2H2.2zm1.6 1.6v10h4V3zm5.6 3.2h4.4v8.4H9.4zm1.6 1.6V13h1.2V7.8zM4.3 4.2h1.2v1.2H4.3zm1.8 0h1.2v1.2H6.1zM4.3 6.3h1.2v1.2H4.3zm1.8 0h1.2v1.2H6.1zM4.3 8.4h1.2v1.2H4.3zm1.8 0h1.2v1.2H6.1z" />,
  eye: <><path fillRule="evenodd" d="M8 3.3c-3.15 0-5.8 1.9-7 4.7 1.2 2.8 3.85 4.7 7 4.7s5.8-1.9 7-4.7c-1.2-2.8-3.85-4.7-7-4.7zm0 1.6c2.3 0 4.35 1.25 5.3 3.1-.95 1.85-3 3.1-5.3 3.1S3.65 9.85 2.7 8C3.65 6.15 5.7 4.9 8 4.9z" /><circle cx="8" cy="8" r="1.85" /></>,
  'change-request': <><path d="M4 4.75v6.5M12 11.25V7.9A2.9 2.9 0 0 0 9.1 5H7.5" fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.5" /><path d="M9.4 2.9 7 5.3l2.4 2.4" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" /><circle cx="4" cy="2.9" r="1.85" /><circle cx="4" cy="13.1" r="1.85" /><circle cx="12" cy="13.1" r="1.85" /></>,
  filter: <path d="M1.6 2.6h12.8L9.6 8.4v4.2l-3.2 1.8v-6z" />,
  'collapse-all': <><path d="M8 1.9 12.2 6.1 11.1 7.2 8 4.1 4.9 7.2 3.8 6.1z" /><path d="M8 8.7l4.2 4.2-1.1 1.1L8 10.9 4.9 14 3.8 12.9z" /></>,
  ...MNT_GLYPH_CONTENT,
} as const satisfies Record<KyumiGlyphName, ReactNode>

export type KyumiIconProps = Omit<SVGProps<SVGSVGElement>, 'name'> & {
  label?: string
  name: KyumiGlyphName
}

export function KyumiIcon({ className, label, name, ...props }: KyumiIconProps) {
  return (
    <svg
      aria-hidden={label ? undefined : true}
      aria-label={label}
      className={cn('k-icon', className)}
      fill="currentColor"
      focusable="false"
      role={label ? 'img' : undefined}
      viewBox="0 0 16 16"
      {...props}
    >
      {GLYPH_CONTENT[name]}
    </svg>
  )
}
