// A tag with no clear place on screen (History says "Tag hidden: no room on screen.", measurement.js hiddenTagLine).
export const NO_ROOM_REASON = 'No clear label position';
const separated = (a, b, padding) => a.x + a.width + padding <= b.x || b.x + b.width + padding <= a.x || a.y + a.height + padding <= b.y || b.y + b.height + padding <= a.y;

// `blocked` is never covered (panels, strip, cube). `prefer` lists softer groups (pin heads, witness dots) in the order
// they are given up: a label first looks for a spot clear of all of them, then drops the last group, and so on, so a
// label is hidden only when no spot clear of `blocked` exists (card F4 corrections 5 and 10). The side and far
// candidates come after the original six, so earlier placements are unchanged.
// Wave 3 visual call 1 (card UX3): during a view glide a tag keeps the side it had when the glide started. `held` is the
// tag's offset from its anchor then ({dx, dy}); the tag follows its anchor at that offset, kept inside the stage. Hidden
// when its anchor leaves the stage, as the full choice would hide it.
export function heldPlacement(label, held, {width, height, padding = 8}) {
  const {anchor, width:labelWidth, height:labelHeight} = label;
  if (!anchor || !Number.isFinite(anchor.x) || !Number.isFinite(anchor.y) || anchor.x < 0 || anchor.x > width || anchor.y < 0 || anchor.y > height)
    return {...label, hidden:true, reason:label.unavailableReason || 'Witness is outside the viewport'};
  const x = Math.max(padding, Math.min(anchor.x + held.dx, width - padding - labelWidth));
  const y = Math.max(padding, Math.min(anchor.y + held.dy, height - padding - labelHeight));
  return {...label, x, y, width:labelWidth, height:labelHeight, hidden:false, held:true};
}

export function placeDimensionLabels(labels, {width, height, blocked = [], prefer = [], padding = 8}) {
  const placed = [];
  const tiers = prefer.map((_, index) => [...blocked, ...prefer.slice(0, prefer.length - index).flat()]).concat([blocked]);
  return labels.map(label => {
    const {anchor, width:labelWidth, height:labelHeight} = label;
    if (!anchor || !Number.isFinite(anchor.x) || !Number.isFinite(anchor.y) ||
      anchor.x < 0 || anchor.x > width || anchor.y < 0 || anchor.y > height) return {...label, hidden:true, reason:label.unavailableReason || 'Witness is outside the viewport'};
    const offsets = [[24,-labelHeight - 16], [24,16], [-labelWidth - 24,-labelHeight - 16], [-labelWidth - 24,16],
      [-labelWidth / 2,-labelHeight - 24], [-labelWidth / 2,24], [28,-labelHeight / 2], [-labelWidth - 28,-labelHeight / 2],
      [24,-labelHeight - 56], [-labelWidth - 24,-labelHeight - 56], [24,56], [-labelWidth - 24,56]];
    for (const rects of tiers) {
      for (const [dx,dy] of offsets) {
        const candidate = {x:anchor.x + dx,y:anchor.y + dy,width:labelWidth,height:labelHeight};
        if (candidate.x < padding || candidate.y < padding || candidate.x + candidate.width > width - padding || candidate.y + candidate.height > height - padding) continue;
        if ([...rects, ...placed].some(rect => !separated(candidate,rect,padding))) continue;
        placed.push(candidate);
        return {...label, ...candidate, hidden:false};
      }
    }
    return {...label, hidden:true, reason:NO_ROOM_REASON};
  });
}
