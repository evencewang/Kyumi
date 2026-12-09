import { Fragment, useRef, useState, type RefObject } from 'react'
import { Info } from 'lucide-react'

import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'

import { IssueKindGlyph } from '../side-card/components/IssueKindGlyph'
import { issueKind } from '../side-card/lib/issue-kind'
import { severityTagLabel } from './issue-tag-options'
import { SeverityMark } from './issue-tags'
import type { ViewerIssueDiscussionSession } from './use-selected-issue'

/**
 * The file and revision the details name: the viewer's file on show, or on
 * the canvas the Issue's own file (none when it was raised on no file) and
 * the revision the node header shows. `mode` names the view, when known.
 */
export interface IssueDetailsFile {
  name: string | null
  revisionNumber: number | null
  mode: '2d' | '3d' | null
}

/**
 * The element whose padding box gives the content edges the popover lines
 * up with, found from the ⓘ. The viewer's is its sidecard's Issue view head.
 */
export type IssueDetailsEdges = (trigger: HTMLElement | null) => HTMLElement | null

const viewerIssueEdges: IssueDetailsEdges = (trigger) => trigger?.closest('.mnt-viewer-issue-host')
  ?.querySelector<HTMLElement>('.mnt-viewer-issue-list__detail-head') ?? null

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/**
 * "20 Sep 2026, 10:00", as the canvas file detail spells a date and time:
 * months from a fixed table, so September reads "Sep".
 */
function dateTimeLabel(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.valueOf())) return value
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getUTCDate()} ${SHORT_MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}, ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`
}

/**
 * Where the details popover lines up: under the ⓘ, between the card's
 * content edges (the Issue view's own inset, `edges`), so it ends on the
 * right one and never runs past the left one. On its own, outside a card,
 * it is the ⓘ itself.
 */
function contentEdgesUnder(trigger: HTMLElement | null, edges: IssueDetailsEdges) {
  const own = trigger?.getBoundingClientRect()
  const top = own?.top ?? 0
  const height = own?.height ?? 0
  let left = own?.left ?? 0
  let width = own?.width ?? 0
  const head = edges(trigger)
  if (head) {
    const box = head.getBoundingClientRect()
    const style = head.ownerDocument.defaultView?.getComputedStyle(head)
    left = box.left + (Number.parseFloat(style?.paddingLeft ?? '') || 0)
    width = Math.max(0, box.right - (Number.parseFloat(style?.paddingRight ?? '') || 0) - left)
  }
  return { x: left, y: top, left, top, width, height, right: left + width, bottom: top + height }
}

/**
 * A file name that wraps only after an underscore or at a space: each part
 * stays whole, so the extension stays with the last one. A single part too
 * long for the popover still wraps inside itself rather than running out.
 */
function FileName({ name }: { name: string }) {
  return <span className="mnt-viewer-issue-list__file-name">
    {name.split(/( +)/).map((word, index) => <Fragment key={index}>
      {word.trim() ? word.split(/(?<=_)/).map((part, partIndex) => <Fragment key={partIndex}>
        {partIndex ? <wbr /> : null}
        <span className="mnt-viewer-issue-list__file-part">{part}</span>
      </Fragment>) : word}
    </Fragment>)}
  </span>
}

/**
 * The header's ⓘ and the Issue's details under it, read-only: kind and
 * severity change only through their tags. The file and revision are the
 * card's (`IssueDetailsFile`): the File row only while there is a file, and
 * the Revision row whenever the card knows one. The popover closes on the ⓘ,
 * a press outside or Escape, which it keeps from collapsing the card, and
 * gives the focus back to the ⓘ. It lines up with the card's content edges
 * (`edges`, the viewer's sidecard by default; read when it opens) and stays
 * inside them.
 */
export function IssueDetailsPopover({ edges = viewerIssueEdges, file, issue, kindLabel, statusLabel, triggerRef }: {
  edges?: IssueDetailsEdges
  file: IssueDetailsFile | null
  issue: NonNullable<ViewerIssueDiscussionSession['issue']>
  kindLabel: string
  statusLabel: string
  triggerRef: RefObject<HTMLButtonElement | null>
}) {
  const author = (issue.author?.full_name ?? issue.author_display_name ?? '').trim()
  const view = file?.mode === '2d' ? 'Drawing' : file?.mode === '3d' ? '3D model' : null
  const revision = file?.revisionNumber != null ? `Rev ${file.revisionNumber}` : null
  const revisionLine = [revision, view].filter(Boolean).join(' · ')
  // The latest edges, read whenever the popover measures its anchor.
  const edgesRef = useRef(edges)
  edgesRef.current = edges
  const [anchor] = useState(() => ({
    getBoundingClientRect: () => contentEdgesUnder(triggerRef.current, edgesRef.current),
    get contextElement() { return triggerRef.current ?? undefined },
  }))
  return <Popover>
    <PopoverTrigger aria-label="Issue details" className="k-button k-button--ghost k-mnt-side-card__hit"
      ref={triggerRef} type="button">
      <Info aria-hidden="true" className="mnt-viewer-issue-list__glyph" />
    </PopoverTrigger>
    <PopoverContent align="end" anchor={anchor} aria-label="Issue details"
      className="k-mnt-v1-9 k-mnt-nested-overlay mnt-viewer-issue-list__details" side="bottom" sideOffset={6}>
      <dl className="mnt-viewer-issue-list__details-rows">
        <div>
          <dt>Kind</dt>
          <dd><IssueKindGlyph kind={issueKind(issue.thread_type)} />{kindLabel}</dd>
        </div>
        <div>
          <dt>Severity</dt>
          <dd><SeverityMark severity={issue.severity} />{severityTagLabel(issue.severity)}</dd>
        </div>
        <div>
          <dt>Status</dt>
          {/* The same dot as the status tag. */}
          <dd className="mnt-viewer-issue-list__details-status" data-tone={statusLabel.toLowerCase()}>
            <span aria-hidden="true" className="mnt-viewer-issue-list__tag-mark" />{statusLabel}
          </dd>
        </div>
        <div>
          <dt>Posted by</dt>
          <dd className="mnt-viewer-issue-list__details-who">
            <span>{author || 'Someone'}</span>
            <time dateTime={issue.created_at}>{dateTimeLabel(issue.created_at)}</time>
          </dd>
        </div>
        {/* Who last edited the description, once someone has (a1 9A). */}
        {issue.body_edited_at ? <div>
          <dt>Last edited by</dt>
          <dd className="mnt-viewer-issue-list__details-who">
            <span>{issue.body_editor_display_name?.trim() || 'Someone'}</span>
            <time dateTime={issue.body_edited_at}>{dateTimeLabel(issue.body_edited_at)}</time>
          </dd>
        </div> : null}
        {file?.name ? <div>
          <dt>File</dt>
          <dd><FileName name={file.name} /></dd>
        </div> : null}
        {revisionLine ? <div>
          <dt>Revision</dt>
          <dd>{revisionLine}</dd>
        </div> : null}
      </dl>
    </PopoverContent>
  </Popover>
}
