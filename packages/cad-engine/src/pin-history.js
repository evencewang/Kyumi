// Card 2.10b (CC103, 18.3A) and its fix round: a host pin's spot in the lab's Undo history. Moved out of main.js by the
// 2.10 fix round so the history's side can be tested with the real inspection state.
import {commitStep} from './gdt-controller.js';

// A host pin's Move spot as one Undo step: the pin's spot before joins the current state (no step), the step holds the
// spot after. `snapshot` is main.js inspectionSnapshot(). Returns the step's id, or null when nothing was recorded.
export function recordPinMoveStep(inspection, snapshot, id, before, after) {
  const spots = {...(inspection.value.pinSpots || {})};
  if (!spots[id]) inspection.replace({...inspection.value, pinSpots: {...spots, [id]: before}});
  const recorded = commitStep(inspection, {...snapshot, pinSpots: {...(inspection.value.pinSpots || {}), [id]: after}}, 'pin');
  return recorded ? inspection.newestId : null;
}

// 2.10b review fix 3 (as takeExternalAnnotations does for GD&T): a pin's spot and strokes the host changed (an upsert, or a
// refused move put back) go into every state the history holds, so an Undo of another step, a Redo or a cancelled gesture
// never puts back what the host said. A pin's own move step keeps its before and after: its undo or redo still goes to
// the host, which refuses it as Stale when someone else moved the pin since (CC114). Strokes are rebased by id (the host's
// added ones joined, its removed ones taken out), so the person's own drawing sessions stay theirs to undo.
const pinStepOf = (command, id) => JSON.stringify(command.before?.pinSpots?.[id] ?? null) !== JSON.stringify(command.after?.pinSpots?.[id] ?? null);
// Card 2.51 review fix 1: `own` rewrites the pin's spot in every state that holds it, its own steps included (a lab-page
// Move spot, which is no step, of a pin that followed a Move anchor).
export function rebasePinHistory(inspection, id, {spot = null, added = [], removed = [], own = false} = {}) {
  if (!id || (!spot && !added.length && !removed.length)) return false;
  const gone = new Set(removed);
  inspection.rebase((snapshot, command) => {
    if (!snapshot || typeof snapshot !== 'object') return snapshot;
    let next = snapshot;
    if (spot && next.pinSpots?.[id] && (own || !(command && pinStepOf(command, id)))) next = {...next, pinSpots: {...next.pinSpots, [id]: spot}};
    const list = next.drawings?.[id];
    if (Array.isArray(list) && (added.length || gone.size)) {
      const kept = list.filter(strokeId => !gone.has(strokeId));
      next = {...next, drawings: {...next.drawings, [id]: [...kept, ...added.filter(strokeId => !kept.includes(strokeId))]}};
    }
    return next;
  });
  return true;
}

// Card 2.51 (batch-1 R3 7A, R4 9B; call 20): a Move anchor is one Undo step for the callout and the linked pins that followed
// it. Each pin's spot before joins the current state (no step), then one step holds the GD&T items (`snapshot`, read after
// the callout's write) and each pin's spot after. With no pin it is the plain GD&T step. Returns the step's id, or null.
export function recordAnchorMoveStep(inspection, snapshot, moves = []) {
  const list = (Array.isArray(moves) ? moves : []).filter(move => move?.id && move.before && move.after);
  if (!list.length) return commitStep(inspection, snapshot, 'annotation') ? inspection.newestId : null;
  inspection.replace({...inspection.value, pinSpots: {...(inspection.value.pinSpots || {}), ...Object.fromEntries(list.map(move => [move.id, move.before]))}});
  const pinSpots = {...(inspection.value.pinSpots || {}), ...Object.fromEntries(list.map(move => [move.id, move.after]))};
  return commitStep(inspection, {...snapshot, pinSpots}, 'annotation') ? inspection.newestId : null;
}

// Card 2.51: a pin the host refused after a Move anchor leaves that step, which keeps the callout and the other pins. 2.51
// review fix 2: the pin is taken out of the step's before and after (never given its current spot, which a later step may
// have moved), so neither Undo nor Redo of that step touches it. `spot` is no longer written. True when the step was there.
export function leavePinStep(inspection, stepId, id, spot) {
  if (!stepId || !id || !spot) return false;
  let found = false;
  inspection.rebase((snapshot, command) => {
    if (!command || command.id !== stepId || !snapshot?.pinSpots?.[id]) return snapshot;
    found = true;
    const {[id]: _left, ...rest} = snapshot.pinSpots;
    return {...snapshot, pinSpots: rest};
  });
  return found;
}
