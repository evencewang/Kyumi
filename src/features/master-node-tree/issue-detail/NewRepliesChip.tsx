import './new-replies-chip.css'

/**
 * "↓ 1 new reply" or "↓ N new replies" at the foot of the replies, over the
 * list: the last thing in the replies' scroller, held to its bottom edge, so
 * it sits above the pin line under it. The holder stays on the page as a
 * polite live region and only the chip comes and goes, so its arrival is
 * said; it stands aside (`hidden`) while an edit or a conflict panel is open,
 * so it never sits over their Cancel · Save. Pressing it brings the first new
 * reply into view (`useNewReplies`).
 */
export function NewRepliesChip({ count, hidden = false, onPress }: {
  count: number
  hidden?: boolean
  onPress: () => void
}) {
  return <div aria-live="polite" className="mnt-issue-new-replies">
    {count > 0 && !hidden ? <button className="k-button k-button--primary mnt-issue-new-replies__chip"
      onClick={onPress} type="button">
      <span aria-hidden="true">↓</span> {count === 1 ? '1 new reply' : `${count} new replies`}
    </button> : null}
  </div>
}
