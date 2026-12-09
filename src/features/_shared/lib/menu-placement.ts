/** Kept off every edge, so a menu never reads as clipped. */
export const MENU_VIEWPORT_MARGIN = 8

export interface MenuPlacementInput {
  /** Where the menu was asked for — a pointer, or a row's own rect for a key. */
  x: number
  y: number
  /**
   * What to flip *above* when opening downwards would overflow. Defaults to
   * `y`, which is right for a pointer: the menu lands where the cursor is and
   * flipping puts its bottom edge there.
   *
   * A **button** needs the other edge. Opening below it means `y` is its
   * bottom, so flipping to `y - height` lays the menu's bottom edge along the
   * button's bottom edge — directly over the control that opened it, with the
   * cursor (at the button's centre) sitting on a menu item. Measured, that put
   * *Remove* under the pointer on the bottom row, so a second click on ⋯ opened
   * a delete dialog for a Part nobody chose. Passing the button's **top** here
   * flips it clear.
   */
  flipAboveY?: number
  menuWidth: number
  menuHeight: number
  viewportWidth: number
  viewportHeight: number
}

export interface MenuPlacement {
  left: number
  top: number
  /** What the menu may occupy. Larger than the menu whenever it already fits. */
  maxHeight: number
}

/**
 * Where a menu opened at `(x, y)` actually goes.
 *
 * Down and to the right of the origin, which is where a menu is expected —
 * until that would overflow, and then to the other side of the origin rather
 * than merely nudged, so the pointer never ends up on top of the item it
 * lands on. Flipping is only an improvement while the other side has room: a
 * menu wider than the space available flips to a negative offset, which is off
 * screen with nothing to scroll, so the last step is a clamp.
 *
 * `maxHeight` exists because flipping cannot save a menu taller than the
 * viewport, and the failure is silent — the items past the edge are simply
 * unreachable. Nine items fit any ordinary window; a phone in landscape is
 * where that stops being true.
 */
export function menuPlacement({
  x,
  y,
  flipAboveY,
  menuWidth,
  menuHeight,
  viewportWidth,
  viewportHeight,
}: MenuPlacementInput): MenuPlacement {
  const fit = (
    origin: number,
    size: number,
    viewport: number,
    flipFrom = origin,
  ) => {
    const limit = viewport - MENU_VIEWPORT_MARGIN
    const flipped = origin + size > limit ? flipFrom - size : origin
    return Math.max(MENU_VIEWPORT_MARGIN, Math.min(flipped, limit - size))
  }

  const top = fit(y, menuHeight, viewportHeight, flipAboveY ?? y)
  return {
    left: fit(x, menuWidth, viewportWidth),
    top,
    maxHeight: viewportHeight - MENU_VIEWPORT_MARGIN - top,
  }
}
