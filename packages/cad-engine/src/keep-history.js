// Card 2.63 (71.1 B, reverses CC149): a press of the Measure card's Keep, K, or a tag's pushpin is one lab Undo step. History is outside the
// inspection snapshot, so the step holds the keep itself: `measureKeeps`, a map of History record id to its kept state,
// carried forward in main.js inspectionSnapshot() like `pinSpots` (2.10b, 2.51). Only a 'keep' step changes it, and only
// the walk of a 'keep' step writes it back. A History change by another route (History's own Keep or Stop keeping,
// Remove, Clear, a host restore) takes the records it changed out of every state the history holds and drops the steps
// that kept or stopped keeping them, wherever they wait (review fix 1, as 2.51's rebasePinHistory), so an old step never
// undoes it.
import {commitStep} from './gdt-controller.js';

const keepsOf = snapshot => snapshot?.measureKeeps && typeof snapshot.measureKeeps === 'object' ? snapshot.measureKeeps : {};
const keyOf = id => String(id);

// A press that kept (`kept` true) or stopped keeping record `id`: its state before joins the current state (no step), then
// one step holds its state after. Only the keep differs between the step's before and after. Returns the step's id, or null.
export function recordKeepStep(inspection, id, kept) {
  if (id === null || id === undefined) return null;
  // An open gesture is settled first, so the keep never joins its step (as commitStep does). Review fix 2: it opens again
  // after the keep, so the rest of that gesture (a section plane drag, whose moves are changes inside one transaction) stays
  // one step; an Escape during it then puts it back where it was at the keep.
  const gesture = inspection.inTransaction;
  if (gesture) { if (inspection.dirty) inspection.finish(); else inspection.cancel(); }
  const key = keyOf(id);
  inspection.replace({...inspection.value, measureKeeps: {...keepsOf(inspection.value), [key]: !kept}});
  const next = {...inspection.value, measureKeeps: {...keepsOf(inspection.value), [key]: Boolean(kept)}};
  const recorded = commitStep(inspection, next, 'keep') ? inspection.newestId : null;
  if (gesture) inspection.begin();
  return recorded;
}

// Records `ids` changed by another route: each leaves every state, and every step that kept or stopped keeping it is
// dropped from Undo and Redo. True when anything changed.
export function forgetKeeps(inspection, ids = []) {
  const gone = new Set([...ids].map(keyOf));
  if (!gone.size) return false;
  const steps = new Set();
  let touched = false;
  inspection.rebase((snapshot, command) => {
    if (command) for (const key of gone) if (keepsOf(command.before)[key] !== keepsOf(command.after)[key]) steps.add(command.id);
    const keeps = keepsOf(snapshot);
    if (!snapshot || ![...gone].some(key => key in keeps)) return snapshot;
    touched = true;
    const rest = Object.fromEntries(Object.entries(keeps).filter(([key]) => !gone.has(key)));
    return {...snapshot, measureKeeps: rest};
  });
  for (const step of steps) inspection.drop(step);
  return touched || steps.size > 0;
}

// The walk of a 'keep' step (Undo or Redo): `state` is the state walked to. Each record whose kept state differs is set to
// it (`setKept(id, kept)`, {ok, reason}). A record gone, or a keep refused (the kept limit reached since), is forgotten.
// `skip`: the step changed nothing (stale, or nothing left to set: review fix 1), so the caller walks on and a press is never
// spent on nothing. `refusal`: the Keep's own refusal words.
export function walkKeepStep(inspection, state, {keptState, setKept}) {
  const stale = [];
  let applied = false, refusal = null;
  for (const [key, kept] of Object.entries(keepsOf(state))) {
    const now = keptState(Number(key));
    if (now === null) { stale.push(key); continue; }
    if (now === kept) continue;
    let outcome;
    try { outcome = setKept(Number(key), kept); } catch (error) { console.error(error); outcome = {ok: false}; }
    if (outcome?.ok) applied = true;
    else { stale.push(key); refusal = refusal || outcome?.reason || null; }
  }
  if (stale.length) forgetKeeps(inspection, stale);
  return {applied, refusal, skip: !applied && !refusal};
}
