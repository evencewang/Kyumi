/**
 * Where a cascade hangs beside its card (R125; the prototype's own numbers).
 * It is a file of its own because the box's component may export only its
 * component, and because the stage places the box while the box draws it.
 *
 * The 300 is `--k-h-region`, the locked sheet's own region height, which the
 * box is drawn at; `stage-levels-sheet.test.ts` holds the two together.
 */
const STAGE_LEVEL_HEIGHT = 300
const STAGE_LEVEL_JOIN = 40

/**
 * One join out from the card's right edge, and centred on the card's own join
 * line, which is the line a branch's edge leaves by. The card's top is the
 * wrong anchor: the box is taller than any card, so a top-hung box leaves the
 * rule pointing at nothing below the card's edge.
 */
export function stageLevelPlacement(
  card: { x: number; y: number },
  joinY: number,
  cardWidth: number,
): { left: number; top: number; '--k-mnt-level-join': string } {
  return {
    left: card.x + cardWidth + STAGE_LEVEL_JOIN,
    top: joinY - STAGE_LEVEL_HEIGHT / 2,
    // The gap the surface leaves and the rule the box draws across it are one
    // number, so a change to it cannot leave the two disagreeing.
    '--k-mnt-level-join': `${STAGE_LEVEL_JOIN}px`,
  }
}

/**
 * The box's own id on the page, which the blade names in `aria-controls`: a
 * screen reader hears the flap say what it opened, and the box can hand focus
 * back to the flap when it closes.
 */
export function stageLevelDomId(partId: string): string {
  return `stage-levels:${partId}`
}
