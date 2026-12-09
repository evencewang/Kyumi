// Card NV2 item 5 (DECISIONS "Trackpad orbit and the pivot dot" 4; reports/NV2/DOT-DIAGNOSIS.md fix 1 and 5; main.js sweep
// Minor 8c): the pivot dot's show and hide, as one pure state machine with one owner.
//
// - press(owner, {orbit, pivot}): a press by `owner` ('mouse' for mouse, pen and trackpad; 'touch' for a finger). An
//   orbit press with a pivot shows the dot there at once (from the press, before any movement); any other press by the
//   owner hides it. NV2 review Minor 7: an owner blocks the other device only while its drag moves. A non-orbit press by
//   the other device never hides the dot (a palm on a touch laptop); an orbit press by it takes the dot from an owner
//   that is only pressed (a finger resting still, or one whose lift was lost).
// - move(owner, pivot): the owner's drag step; the dot follows the pivot (it stays under the press on screen). A step by
//   a device that does not own the dot takes it when nobody owns it or the owner is not moving.
// - end(owner, reason): the owner's release, cancel, lost capture (moved or not), chord release, a second finger, Escape
//   or a camera action ending the drag: hidden. main.js calls it inside the pointerup handler itself, so the frame painted
//   after a still release has no dot (the card's one-frame rule: shown while the press is held, gone by the next frame).
//   `reason` is only recorded, for checks.
// - blur(): the window lost focus: hidden whoever owns it.
// Each call returns the snapshot {visible, owner, point, reason}; main.js draws it (placePivotDot).
export const PIVOT_DOT_OWNERS = Object.freeze(['mouse', 'touch']);
export const PIVOT_DOT_END_REASONS = Object.freeze(['release', 'cancel', 'lost-capture', 'chord', 'second-finger', 'escape', 'camera-action', 'blur', 'reset']);

const finite3 = value => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);

export function createPivotDotState() {
  let owner = null;
  let point = null;
  let reason = null;
  let moving = false;
  const snapshot = () => ({visible: Boolean(owner && point), owner, point: point ? [...point] : null, reason});
  const clear = why => { owner = null; point = null; reason = why; moving = false; };
  const take = (by, pivot, why, isMoving) => { owner = by; point = [...pivot]; reason = why; moving = isMoving; };
  return {
    press(by, {orbit = false, pivot = null} = {}) {
      if (!PIVOT_DOT_OWNERS.includes(by)) return snapshot();
      const valid = orbit && finite3(pivot);
      if (owner && owner !== by && (moving || !valid)) return snapshot();
      if (valid) take(by, pivot, 'press', false);
      else clear('not-orbit');
      return snapshot();
    },
    move(by, pivot) {
      if (!finite3(pivot)) return snapshot();
      if (owner === by) { point = [...pivot]; moving = true; }
      else if (!owner || !moving) take(by, pivot, 'move', true);
      return snapshot();
    },
    end(by, why = 'release') {
      if (owner === by) clear(why);
      return snapshot();
    },
    blur() { clear('blur'); return snapshot(); },
    get visible() { return Boolean(owner && point); },
    get owner() { return owner; },
    get point() { return point ? [...point] : null; },
    get reason() { return reason; },
    get moving() { return moving; },
  };
}
