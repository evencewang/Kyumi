import { useId, useRef, type ReactNode, type Ref, type RefObject } from 'react'
import { ArrowLeft, ArrowRight } from 'lucide-react'

import { KyumiMntMenuContent, KyumiMntTooltipContent } from '@/components/ui/kyumi-mnt-overlays'
import {
  KyumiMenu,
  KyumiMenuItem,
  KyumiMenuSeparator,
  KyumiMenuTrigger,
  KyumiTooltip,
  KyumiTooltipTrigger,
} from '@/components/ui/kyumi-overlays'
import { KyumiIcon } from '@/design-system'

import { ArchiveGlyph } from '../side-card/components/SideCardGlyphs'

/** What Carry forward does, on hover and for a screen reader (a2 5). */
const CARRY_FORWARD_SENTENCE =
  'When the next revision is released, this issue moves to it with its tasks, comments and pins.'
/** What Unmark does (coordinator default). */
const UNMARK_SENTENCE = 'This issue stays on this revision when the next one is released.'

/**
 * Carry forward, or Unmark on a marked Issue (21-issues-tasks F8, R38,
 * R189), the first of the lifecycle group in the canvas's Issue "…": an arrow,
 * or a back arrow for Unmark, and its sentence as the row's tooltip and
 * accessible description.
 */
export function CarryMenuItem({ carried, disabled, onPress }: {
  /** The Issue is marked: the row reads Unmark. */
  carried: boolean
  disabled: boolean
  onPress: () => void
}) {
  const describedBy = useId()
  const sentence = carried ? UNMARK_SENTENCE : CARRY_FORWARD_SENTENCE
  const Glyph = carried ? ArrowLeft : ArrowRight
  // The app's tooltip says the sentence on hover and on keyboard focus
  // (EF13); a copy stands beside the row, hidden, so it describes the row
  // and never joins its name.
  return <>
    <KyumiTooltip>
      <KyumiTooltipTrigger render={<KyumiMenuItem
        aria-describedby={describedBy}
        className="w-full text-left whitespace-nowrap"
        disabled={disabled}
        nativeButton
        onClick={() => { if (!disabled) onPress() }}
        render={<button type="button" />}
      />}>
        <Glyph aria-hidden="true" />
        <span>{carried ? 'Unmark' : 'Carry forward'}</span>
      </KyumiTooltipTrigger>
      <KyumiMntTooltipContent side="left">{sentence}</KyumiMntTooltipContent>
    </KyumiTooltip>
    <span hidden id={describedBy}>{sentence}</span>
  </>
}
/**
 * How far a 24px icon hit reaches past the content edge its 16px glyph ends
 * on (--k-space-4, viewer-takeover.css). A menu that opens from one ends a
 * reach in, on that edge.
 */
const HIT_REACH = 4

/**
 * A reply's "…", the viewer's own form of the canvas row menu: it ends on
 * the content edge its glyph ends on, and Delete comment stands after a
 * divider, as Delete… does in the Issue's "…".
 */
export function ReplyMenu({ editHeld = false, onDelete, onEdit }: {
  /** Edit comment waits while a command is out, a reply's save included (DF23). */
  editHeld?: boolean
  onDelete: () => void
  onEdit: () => void
}) {
  return <span className="k-mnt-side-card__reply-verbs">
    <KyumiMenu>
      <KyumiMenuTrigger aria-label="Comment actions" className="k-button k-button--ghost k-mnt-side-card__hit"
        type="button">
        <KyumiIcon name="more" />
      </KyumiMenuTrigger>
      <KyumiMntMenuContent align="end" alignOffset={HIT_REACH} aria-label="Comment actions">
        <KyumiMenuItem className="w-full text-left whitespace-nowrap" disabled={editHeld} nativeButton
          onClick={() => { if (!editHeld) onEdit() }} render={<button type="button" />}>
          <span>Edit comment</span>
        </KyumiMenuItem>
        <KyumiMenuSeparator />
        <KyumiMenuItem className="k-mnt-side-card__menu-row--danger w-full text-left whitespace-nowrap" nativeButton
          onClick={onDelete} render={<button type="button" />}>
          <span>Delete comment</span>
        </KyumiMenuItem>
      </KyumiMntMenuContent>
    </KyumiMenu>
  </span>
}

/**
 * The Issue's "…" in the card header: Archive then Delete…, or Restore then
 * Delete… once archived (the canvas head's menu, §2.10). `lead` rows come
 * first, in the lifecycle verb's group (the canvas's Carry forward or
 * Unmark; the pin verbs live on the pin line). Delete… closes the menu onto the
 * confirm's Cancel (`deleteCancelRef`), not back onto the menu's button; a
 * card with no delete offers none. The menu ends on the content edge.
 */
export function IssueActionsMenu({
  busy, deleteCancelRef, lead, lifecycle, onDelete, onLifecycle, triggerRef,
}: {
  busy: boolean
  deleteCancelRef: RefObject<HTMLButtonElement | null>
  lead?: ReactNode
  lifecycle: 'archive' | 'restore'
  onDelete?: () => void
  onLifecycle: () => void
  triggerRef: Ref<HTMLButtonElement>
}) {
  const deleteChosen = useRef(false)
  return <KyumiMenu>
    <KyumiMenuTrigger aria-label="Issue actions" className="k-button k-button--ghost k-mnt-side-card__hit"
      ref={triggerRef} type="button">
      <KyumiIcon name="more" />
    </KyumiMenuTrigger>
    <KyumiMntMenuContent align="end" alignOffset={HIT_REACH} aria-label="Issue actions"
      className="mnt-viewer-issue-list__issue-menu" finalFocus={() => {
      if (!deleteChosen.current) return true
      deleteChosen.current = false
      return deleteCancelRef.current ?? false
    }}>
      {lead}
      <KyumiMenuItem
        className="w-full text-left whitespace-nowrap"
        disabled={busy}
        nativeButton
        onClick={() => {
          if (busy) return
          onLifecycle()
        }}
        render={<button type="button" />}
      >
        {/* Archive and Restore share the archive box (a3 2A). */}
        <ArchiveGlyph />
        <span>{lifecycle === 'archive' ? 'Archive' : 'Restore'}</span>
      </KyumiMenuItem>
      {onDelete ? <>
        <KyumiMenuSeparator />
        <KyumiMenuItem
          className="k-mnt-side-card__menu-row--danger w-full text-left whitespace-nowrap"
          disabled={busy}
          nativeButton
          onClick={() => {
            if (busy) return
            deleteChosen.current = true
            onDelete()
          }}
          render={<button type="button" />}
        >
          <KyumiIcon aria-hidden="true" name="trash" />
          <span>Delete…</span>
        </KyumiMenuItem>
      </> : null}
    </KyumiMntMenuContent>
  </KyumiMenu>
}
