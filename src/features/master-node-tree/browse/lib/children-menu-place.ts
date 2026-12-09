import type { MasterNodeTreeCameraTarget } from '../../types'

/** The gap between the cards and the menu, on screen: `--k-space-16`. */
export const CHILDREN_MENU_GAP = 16
/** How close the menu may come to the stage's edge, on screen: `--k-space-8`. */
export const CHILDREN_MENU_MARGIN = 8

export type ChildrenMenuSide = 'right' | 'left'

/**
 * The tallest the menu may be on a stage this tall, on screen: the stage
 * less its margin above and below, so a short stage never loses the menu's
 * head or foot (its rows scroll instead).
 */
export function childrenMenuRoom(stageHeight: number): number | null {
  return stageHeight > 0 ? Math.max(0, stageHeight - 2 * CHILDREN_MENU_MARGIN) : null
}

export interface PlaneBox {
  x: number
  y: number
  width: number
  height: number
}

/** How far the menu's bottom stays above the camera controls, on screen: `--k-space-8`. */
export const CHILDREN_MENU_CONTROLS_GAP = 8

/**
 * The menu's top on screen, lifted so it never sits under the camera
 * controls (`controls`, a screen box on the stage): where the boxes would
 * overlap, its bottom goes `--k-space-8` above the controls' top. The stage
 * clamp is applied after it, and still wins.
 */
function clearOfControls(
  x: number,
  y: number,
  menu: { width: number; height: number },
  controls: PlaneBox | null | undefined,
): number {
  if (!controls) return y
  const overlaps = x < controls.x + controls.width && x + menu.width > controls.x
    && y < controls.y + controls.height && y + menu.height > controls.y
  return overlaps ? controls.y - CHILDREN_MENU_CONTROLS_GAP - menu.height : y
}

/**
 * Where the "On the stage" menu sits (01f-follow, "beside the cards"): right
 * of the widest of the parent's drawn child cards and its list node, a
 * `--k-space-16` gap on screen, with its bottom level with the list node's
 * bottom. With no room on the right it opens left of the leftmost of those
 * boxes (10A). It never leaves the stage: it is clamped both ways, and where
 * the clamp and "bottom level with the list node" disagree the clamp wins.
 *
 * The side is chosen once, when the menu attaches (`side` null), and handed
 * back to keep while the menu stays open, so a pan never flips it.
 *
 * `boxes` are on the camera plane (the list node's first); `stage` and `menu`
 * are screen pixels, the menu's own size at 100%, since it counters the
 * camera's zoom. The answer is the menu's top-left on the camera plane.
 * Without a measured stage (no layout yet) nothing is clamped. It never
 * sits under the camera controls (`controls`, screen pixels on the stage).
 */
export function placeChildrenMenu({
  boxes,
  camera,
  controls,
  menu,
  side,
  stage,
}: {
  boxes: readonly PlaneBox[]
  camera: MasterNodeTreeCameraTarget
  controls?: PlaneBox | null
  menu: { width: number; height: number }
  side: ChildrenMenuSide | null
  stage: { width: number; height: number } | null
}): { side: ChildrenMenuSide; left: number; top: number } {
  const listNode = boxes[0]
  const scale = Math.max(Number.EPSILON, camera.scale)
  const toScreenX = (x: number) => camera.x + x * scale
  const toScreenY = (y: number) => camera.y + y * scale
  const right = Math.max(...boxes.map((box) => toScreenX(box.x + box.width)))
  const left = Math.min(...boxes.map((box) => toScreenX(box.x)))
  const bottom = listNode ? toScreenY(listNode.y + listNode.height) : camera.y

  const rightX = right + CHILDREN_MENU_GAP
  const leftX = left - CHILDREN_MENU_GAP - menu.width
  const measured = stage !== null && stage.width > 0 && stage.height > 0
  const chosen: ChildrenMenuSide = side
    ?? (!measured || rightX + menu.width <= stage.width - CHILDREN_MENU_MARGIN ? 'right' : 'left')

  // The menu is never taller than the room the stage leaves it (its rows
  // scroll), so the clamp below always has room to keep it whole.
  const height = measured
    ? Math.min(menu.height, childrenMenuRoom(stage.height) ?? menu.height)
    : menu.height
  const clamp = (value: number, size: number, room: number) => (measured ? Math.max(
    CHILDREN_MENU_MARGIN,
    Math.min(room - size - CHILDREN_MENU_MARGIN, value),
  ) : value)
  const screenX = clamp(chosen === 'right' ? rightX : leftX, menu.width, stage?.width ?? 0)
  const screenY = clamp(
    clearOfControls(screenX, bottom - height, { width: menu.width, height }, controls),
    height,
    stage?.height ?? 0,
  )
  return {
    side: chosen,
    left: (screenX - camera.x) / scale,
    top: (screenY - camera.y) / scale,
  }
}

/** The gap between the parent's card and a menu hung under it, on screen: `--k-space-6`, the revision list's. */
export const CHILDREN_MENU_CARD_GAP = 6

export type ChildrenMenuPlacement = 'below' | 'above'

/**
 * Where the "On the stage" menu sits when it opened for a parent with no
 * list node (01f-follow right-click, 7A): under the parent's card like the
 * revision list, its left edge on the card's left edge and its top
 * `--k-space-6` below the card's bottom; with no room below on the stage, it
 * sits above the card instead, its bottom `--k-space-6` off the card's top.
 * It never leaves the stage (clamped both ways), and is never taller than the
 * room the stage leaves it.
 *
 * Above or below is chosen once, when the menu attaches (`placement` null),
 * and handed back to keep while the menu stays open, so a pan never flips it.
 * `card` is on the camera plane; `stage` and `menu` are screen pixels. The
 * answer is the menu's top-left on the camera plane. It never sits under the
 * camera controls (`controls`, screen pixels on the stage).
 */
export function placeChildrenMenuUnderCard({
  camera,
  card,
  controls,
  menu,
  placement,
  stage,
}: {
  camera: MasterNodeTreeCameraTarget
  card: PlaneBox
  controls?: PlaneBox | null
  menu: { width: number; height: number }
  placement: ChildrenMenuPlacement | null
  stage: { width: number; height: number } | null
}): { placement: ChildrenMenuPlacement; left: number; top: number } {
  const scale = Math.max(Number.EPSILON, camera.scale)
  const cardLeft = camera.x + card.x * scale
  const cardTop = camera.y + card.y * scale
  const cardBottom = camera.y + (card.y + card.height) * scale
  const measured = stage !== null && stage.width > 0 && stage.height > 0
  const height = measured
    ? Math.min(menu.height, childrenMenuRoom(stage.height) ?? menu.height)
    : menu.height
  const belowY = cardBottom + CHILDREN_MENU_CARD_GAP
  const chosen: ChildrenMenuPlacement = placement
    ?? (!measured || belowY + height <= stage.height - CHILDREN_MENU_MARGIN ? 'below' : 'above')
  const clamp = (value: number, size: number, room: number) => (measured ? Math.max(
    CHILDREN_MENU_MARGIN,
    Math.min(room - size - CHILDREN_MENU_MARGIN, value),
  ) : value)
  const screenX = clamp(cardLeft, menu.width, stage?.width ?? 0)
  const screenY = clamp(
    clearOfControls(
      screenX,
      chosen === 'below' ? belowY : cardTop - CHILDREN_MENU_CARD_GAP - height,
      { width: menu.width, height },
      controls,
    ),
    height,
    stage?.height ?? 0,
  )
  return {
    placement: chosen,
    left: (screenX - camera.x) / scale,
    top: (screenY - camera.y) / scale,
  }
}
