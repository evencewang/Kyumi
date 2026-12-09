import type { ReactNode } from 'react'

import type { IssueProjectionWire } from '@/features/_shared'

import { issueKind, type MasterNodeTreeIssueKind } from '../lib/issue-kind'
import { issueSeverityLabel, issueTileSeverity } from '../lib/severity'

/**
 * The four kind glyphs seated on the MNT Side Card v2 tiles, lifted verbatim.
 * They are not in the shipped glyph set yet, so they stay local to the side
 * card rather than joining the design-system registry.
 *
 * Question is the lab's speech bubble (card 5.15; batch-1 G6 B, R4 21A): the
 * two filled paths of lab card 2.49, the ring then the mark, copied as they
 * are from the lab's `KIND_GLYPHS.question` (`comments-panel.js`, call 18).
 * The ring's hole winds against its outline, so evenodd draws it as the lab's
 * nonzero does.
 */
const KIND_GLYPH: Record<MasterNodeTreeIssueKind, ReactNode> = {
  question: (
    <>
      <path fillRule="evenodd" d="M3.8 1.5H12.2A2.4 2.4 0 0 1 14.6 3.9V9.7A2.4 2.4 0 0 1 12.2 12.1H7.7L4.92 14.5A.8 .8 0 0 1 3.6 13.9V12.09A2.4 2.4 0 0 1 1.4 9.7V3.9A2.4 2.4 0 0 1 3.8 1.5zM3.8 3.1A.8 .8 0 0 0 3 3.9V9.7A.8 .8 0 0 0 3.8 10.5H4.4A.8 .8 0 0 1 5.2 11.3V12.15L6.88 10.7A.8 .8 0 0 1 7.4 10.5H12.2A.8 .8 0 0 0 13 9.7V3.9A.8 .8 0 0 0 12.2 3.1z" />
      <path d="M7.51 7.59C7.51 6.89 7.75 6.52 8.29 6.19C8.62 5.99 8.74 5.82 8.74 5.58C8.74 5.25 8.45 5.01 8.04 5.01S7.34 5.25 7.3 5.66H6.11C6.15 4.72 6.85 4.1 8.04 4.1S9.89 4.64 9.89 5.5C9.89 6.15 9.56 6.48 9.02 6.85C8.7 7.1 8.57 7.26 8.57 7.59V7.63zM7.42 8.82A.7 .7 0 1 1 8.82 8.82A.7 .7 0 0 1 7.42 8.82z" />
    </>
  ),
  finding: (
    <path fillRule="evenodd" d="M7.1 1.6a5.1 5.1 0 1 0 3.05 9.2l3.15 3.15 1.15-1.15-3.15-3.15A5.1 5.1 0 0 0 7.1 1.6zm0 1.6a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7z" />
  ),
  blocker: (
    <>
      <path fillRule="evenodd" d="M8 1.4a6.6 6.6 0 1 0 0 13.2A6.6 6.6 0 0 0 8 1.4zm0 1.6a5 5 0 0 1 5 5 5 5 0 0 1-5 5 5 5 0 0 1-5-5 5 5 0 0 1 5-5z" />
      <path d="M4.3 7.2h7.4v1.6H4.3z" />
    </>
  ),
  note: <path d="M4 1.6h8v12.8L8 11.4l-4 3z" />,
}

/**
 * The tile's kind glyph at its left, drawn in its severity's colour on both
 * lists (G5c, EF1); the meta line carries no severity dot or word.
 */
export function IssueTileGlyph({ issue }: { issue: Pick<IssueProjectionWire, 'severity' | 'thread_type'> }) {
  // The colour's word on hover (EF4); the tile's name says it too.
  return <span className="k-mnt-side-card__tile-glyph" data-severity={issueTileSeverity(issue)}
    title={issueSeverityLabel(issue)}>
    <IssueKindGlyph kind={issueKind(issue.thread_type)} />
  </span>
}

export function IssueKindGlyph({ kind }: { kind: MasterNodeTreeIssueKind }) {
  return (
    <svg
      aria-hidden="true"
      className="k-mnt-side-card__kind-glyph"
      fill="currentColor"
      focusable="false"
      viewBox="0 0 16 16"
    >
      {KIND_GLYPH[kind]}
    </svg>
  )
}

// The glyphs are exported for their test (5.15).
export { KIND_GLYPH }
