/** The nearest box around `element` that scrolls its content. */
function scrollContainerOf(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node)
    if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight) return node
  }
  return null
}

/**
 * Brings `element` into view by scrolling only its own list, never the boxes
 * around it (EF-E9). After a growth of `grewBy` pixels it moves only when the
 * element was in view before the growth, so a person reading higher up is
 * left where they are.
 */
export function keepInOwnView(element: HTMLElement, grewBy = 0) {
  const box = scrollContainerOf(element)
  if (!box) return
  const over = element.getBoundingClientRect().bottom - box.getBoundingClientRect().bottom
  if (over <= 0) return
  if (grewBy > 0 && over > grewBy + 1) return
  box.scrollTop += over
}
