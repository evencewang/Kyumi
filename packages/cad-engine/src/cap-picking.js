// Cut surface picks in the lab (card MX2): when to ask for section profiles, what a hover on a cap shows and commits, what
// the cap look draws, and a cut surface pin's re-find. No Three.js; main.js supplies the viewer's state through `lab`.
//
// Rules (card MX2 items 1, 2 and 6; 14A, 3A, plan review settled 5; G5 review "MX2 risks"):
// - profiles are asked for only while Measure or Place Pin is armed, the model is assembled, a cut is on and the service
//   advertises section_profile_v1; only once the cut has settled (CAP_SETTLE_MS unchanged, never during a plane drag) and
//   never on hover; a cut change drops them;
// - a cap is pickable only by Measure (its own picks, not a frame or total pick) and Place Pin, in a Selection Mode that
//   picks faces, edges or vertices; with no tool armed, while exploded, in wireframe or without the service it stays
//   refused as before (CAP_NOTICE and the zigzag rim).

import {capFaceAt, capFaceRef, capPickRef, capSnapCandidates, CAP_SETTLE_MS, createCapProfiles, cutFromSignature, labCut, partsMeetingCut} from './cap-profile.js';

// What a click on the canvas does about a cap under it (card MX2; NV1b-MX2 stack-top review, Major 3). `cap` is the cap
// crossing nearer than the hit (or null), `state` stateAt's reading, `shownTarget` what the hover showed at the press.
// 'loading' and 'failed' say so (a failed read asks again); 'refused' is L2's cap notice; 'nothing' means the cap is
// pickable but the press showed nothing there (its section was still on its way, or the Selection Mode finds no edge or
// vertex in reach): nothing happens, and Measure keeps its picks (a blank click cleared them); 'go' lets the click run.
export function capClickAction({cap = null, state = null, shownTarget = null} = {}) {
  if (!cap) return 'go';
  if (state === 'pending') return 'loading';
  if (state === 'failed') return 'failed';
  if (state !== 'ready') return 'refused';
  return shownTarget ? 'go' : 'nothing';
}
import {enabledCutPlanes} from './cap-test.js';
import {SECTION_PROFILE} from './geometry-client.js';
import {capRefind} from './pin-anchor.js';
import {cutKey, normalizeSavedCut, PIN_TOLERANCE_MM} from './pin-model.js';
import {chooseSnap, snapNotice} from './snapping.js';

// `lab`: {geometryClient, loaded(), payload(), sectionState() (null without a cut), dragging(), parts() (cap-test parts:
// visible, cap-eligible, caps drawn), exploded(), wireframe(), pickContext() (toolContext's tool and forced pick, and the
// click rule's topology), partShown(partId) (shown and not see-through), capabilities() (the capability load, a promise),
// componentName(partId), onReady() (profiles arrived: hover and looks again), onCutChange() (the cut is another cut now),
// capToleranceMm(partId) (the largest display tolerance of the part's faces, pin-model.js faceTolerances; 0.05 mm without)}.
export function createCapPicking(lab, {setTimer = setTimeout, clearTimer = clearTimeout, now = () => Date.now()} = {}) {
  const profiles = createCapProfiles({now, onUpdate: () => lab.onReady?.(),
    request: ({bundleId, cut, partIds}) => lab.geometryClient.request({bundleId, operation: SECTION_PROFILE, cut, partIds})});
  let lastCut = null;
  let timer = 0;
  let pendingKey = null;
  let settledKey = null;
  const settles = [];
  let cutAt = null;
  // A re-render of the model on screen is under way (pause() to resume()): the cut goes off and comes back in it, so
  // nothing is compared until the kept state is back (waves 1 to 5 review, Major 1).
  let paused = false;

  const supported = () => lab.geometryClient.supports(SECTION_PROFILE);
  // use-measured-pick-window (design Decision 2): a cut surface's drawn cap sits off the exact outline by the part's display
  // mesh, so a click is taken within the largest tolerance of the part's faces.
  const capTolerance = partId => ({tolerance: lab.capToleranceMm?.(partId) ?? PIN_TOLERANCE_MM});
  // Can the armed tool pick caps now? `tool` and `forced` are main.js toolContext's; `topology` the click rule's.
  const pickable = ({tool, forced = null, topology = true} = {}) => (tool === 'measure' || tool === 'comment') && !forced && topology
    && lab.loaded() && !lab.exploded() && !lab.wireframe() && supported() && Boolean(lab.sectionState());
  // Wanted: the armed tool can pick caps (never with no tool, a frame or total pick, or Component mode; MX2 review 6).
  const wanted = () => pickable(lab.pickContext());

  // After anything that can change the cut, the parts or the tool (main.js syncInspectionUi). Cheap when nothing changed.
  // A plane drag changes the cut on every frame: the change is taken at the drag's end, and a cancelled drag (the plane
  // back where it was) changes nothing, so the unkept results stay (DECISIONS "Unkept cap results on a plane drag";
  // NV1b-MX2 stack-top review, Minor 14). While no model is loaded, or a re-render is paused, nothing is compared.
  function sync() {
    if (paused || !lab.loaded()) { clearTimer(timer); timer = 0; pendingKey = null; return; }
    const payload = lab.payload();
    const cut = `${payload?.bundleId || ''}|${cutKey(lab.sectionState())}`;
    if (cut !== lastCut && lastCut !== null && lab.dragging()) { clearTimer(timer); timer = 0; pendingKey = null; return; }
    if (cut !== lastCut) {
      const changed = lastCut !== null;
      lastCut = cut;
      profiles.drop();
      clearTimer(timer); timer = 0; pendingKey = null; settledKey = null;
      cutAt = now();
      if (changed) lab.onCutChange?.();
    }
    if (!wanted() || lab.dragging()) { clearTimer(timer); timer = 0; pendingKey = null; if (!wanted()) settledKey = null; return; }
    const local = labCut(lab.sectionState());
    const partIds = local ? partsMeetingCut(lab.parts(), enabledCutPlanes(lab.sectionState())) : [];
    const key = JSON.stringify([payload.bundleId, local?.key || '', partIds]);
    if (key === settledKey || key === pendingKey) return;
    pendingKey = key;
    clearTimer(timer);
    timer = setTimer(() => {
      timer = 0; pendingKey = null; settledKey = key;
      const entry = {cutAt, requestedAt: now(), readyAt: null, parts: partIds.length};
      settles.push(entry);
      if (settles.length > 100) settles.shift();
      const work = profiles.settle({bundleId: payload.bundleId, generation: payload.generation, local, partIds});
      lab.onReady?.();
      Promise.resolve(work).then(() => { entry.readyAt = now(); lab.onReady?.(); }, () => { entry.readyAt = now(); lab.onReady?.(); });
    }, CAP_SETTLE_MS);
  }

  // What a cap under the pointer is: 'ready' (its exact face is known), 'pending' (asked for, not answered yet), 'failed'
  // (its read failed: shown as pending, a click asks again; MX2 review 4), 'refused' (not pickable now, or no exact cap
  // there).
  function stateAt(cap, context) {
    if (!cap || !pickable(context)) return 'refused';
    // Profiles of another cut (the cut moved and the settle has not run yet) are no answer for this one (NV1b-MX2
    // stack-top review, Minor 6): the new cut's are on their way.
    if (profiles.cutKey !== null && labCut(lab.sectionState())?.key !== profiles.cutKey) return 'pending';
    const state = profiles.state(cap.partId);
    if (state === 'pending' || (state === 'none' && (pendingKey || profiles.busy))) return 'pending';
    if (state === 'failed') return 'failed';
    if (state !== 'ready') return 'refused';
    return capFaceAt(profiles.part(cap.partId), cap.key, cap.point, capTolerance(cap.partId)) ? 'ready' : 'refused';
  }

  // The hover target on a cap: the snap the hover shows and what a click commits. `kinds` are the tool's snap kinds in its
  // Selection Mode; `mode` that mode; `pointMode` Measure's Point to point. Null when nothing snaps there.
  function hoverTarget({cap, context, mode = 'auto', kinds = [], cursor, project, snapActive = true, pointMode = false}) {
    if (stateAt(cap, context) !== 'ready') return null;
    const payload = lab.payload();
    const signature = profiles.signature;
    const face = capFaceAt(profiles.part(cap.partId), cap.key, cap.point, capTolerance(cap.partId));
    const best = chooseSnap(capSnapCandidates({face, hit: cap.point, cursor, project}), {kinds});
    if (!best || !signature) return null;
    const partId = cap.partId;
    const generation = payload.generation;
    const measure = context.tool === 'measure';
    const entityMode = measure && !pointMode;
    const saved = normalizeSavedCut(lab.sectionState());
    const picked = capPickRef(best, {generation, partId, cutSignature: signature, entityMode, edgeMode: mode === 'edge'});
    if (!picked) return null;
    // A Measure pick carries the cut it was made on (cleared when the cut changes, kept with a kept result).
    const ref = measure ? {...picked, cut: saved} : picked;
    const lit = mode === 'edge' && best.via ? best.via : best.entity;
    const edge = lit.kind === 'cap-edge' ? face.edges.find(item => item.index === lit.index) || null : null;
    const role = lit.kind === 'cap-face' ? 'face-hover' : edge ? 'edge-hover' : null;
    const showMark = snapActive;
    return {kind: 'cap', partId, key: `cap:${partId}:${lit.kind}:${lit.index}:${best.kind}`, ids: [],
      entity: entityMode ? ref : {generation, partId, ...lit, cutSignature: signature},
      snap: {kind: best.kind, point: best.point, sourcePoint: best.sourcePoint, entity: best.entity, via: best.via || null, distancePx: best.distancePx},
      pointRef: entityMode ? null : ref, showMark, notice: showMark ? snapNotice(best, lab.componentName(partId)) : '',
      look: role ? {key: `hover:${signature}:${partId}:${lit.kind}:${lit.index}`, role, face: role === 'face-hover' ? face : null, edge} : null,
      // Place Pin: a "Cut surface" pin on this cap face, along its normal, keeping the cut (3A, gap 23).
      pin: context.tool === 'comment' ? {cap: capFaceRef(face, {cutSignature: signature}), normal: [...face.normal], sourcePoint: [...best.sourcePoint], snap: best.kind} : null};
  }

  // What the cap look draws: the hover's cap face or edge, and every cap face or edge picked in Measure (A, B and the
  // kept records) that is on the current cut and known. The profiles are assembled positions: while exploded only the
  // hover is drawn (never a cap then), and a hidden or see-through part draws none (MX2 review 2).
  function lookItems({hover = null, measured = []} = {}) {
    const items = [];
    // While a plane is dragged, or once the cut has moved on from the profiles, nothing is drawn: no look of the old cut
    // lags behind (MX2 review 11). The settle brings the new profiles.
    if (lab.dragging() || labCut(lab.sectionState())?.key !== profiles.cutKey) return items;
    const signature = profiles.signature;
    // A hovered cut face or edge that is already picked keeps its Measure look: no orange over a pick (as real lines, gap 3).
    const picked = new Set(measured.filter(ref => ref?.cutSignature === signature).map(ref => `${ref.partId}|${ref.kind}|${ref.index}`));
    const hoverLit = hover?.look ? `${hover.partId}|${hover.look.face ? 'cap-face' : 'cap-edge'}|${hover.look.face ? hover.look.face.index : hover.look.edge?.index}` : null;
    if (hover?.kind === 'cap' && hover.look && lab.partShown(hover.partId) !== false && !(picked.has(hoverLit) && !lab.exploded())) items.push(hover.look);
    if (lab.exploded()) return items;
    for (const ref of measured) {
      if (!ref || !['cap-face', 'cap-edge'].includes(ref.kind) || ref.cutSignature !== signature || lab.partShown(ref.partId) === false) continue;
      const part = profiles.part(ref.partId);
      if (!part?.available) continue;
      if (ref.kind === 'cap-face') {
        const face = part.faces.find(item => item.index === ref.index);
        if (face) items.push({key: `measure:${signature}:${ref.partId}:cap-face:${ref.index}`, role: 'face-measure', face});
      } else {
        const edge = part.faces.flatMap(item => item.edges).find(item => item.index === ref.index);
        if (edge) items.push({key: `measure:${signature}:${ref.partId}:cap-edge:${ref.index}`, role: 'edge-measure', edge});
      }
    }
    return items;
  }

  // Re-find a cut surface pin after reprocessing (card MX2 item 5): its part's section on its saved cut, asked for once.
  // It waits for the service's capabilities (MX2 review 5); a service that cannot section leaves the pin with its note.
  async function refind(pin) {
    try { await lab.capabilities?.(); } catch { /* the check below decides */ }
    const payload = lab.payload();
    const cut = cutFromSignature(pin?.anchor?.cap?.cutSignature);
    if (!payload) return null;
    if (!cut || !supported()) return capRefind(pin, null);
    try {
      const answer = await profiles.exclusive(() => lab.geometryClient.request({bundleId: payload.bundleId, operation: SECTION_PROFILE, cut, partIds: [pin.anchor?.partId]}));
      return capRefind(pin, answer);
    } catch (error) {
      // A stale or refused signature: the pin stays where it was, with the anchor note.
      return capRefind(pin, null);
    }
  }

  return {
    sync,
    pickable,
    stateAt,
    hoverTarget,
    lookItems,
    refind,
    // A click on a cap whose read failed asks again.
    retry: () => profiles.retry().then(() => lab.onReady?.()),
    // A new model: everything goes. A re-render of the model on screen (card UX1's Up axis or Rotate style) keeps the
    // profiles: the parts and their world positions are the same (NV1b-MX2 stack-top review, Minor 7).
    reset() { profiles.drop(); clearTimer(timer); timer = 0; pendingKey = null; settledKey = null; lastCut = null; paused = false; },
    // A re-render keeps the cut: between pause() (before the scene goes) and resume() (once the kept state is back) the
    // cut's brief absence is no cut change, so an unkept cap result stays and the profiles are asked for once.
    pause() { paused = true; clearTimer(timer); timer = 0; pendingKey = null; },
    resume() { paused = false; },
    // For the live checks.
    get state() {
      return {signature: profiles.signature, cutKey: profiles.cutKey, busy: profiles.busy, pending: Boolean(pendingKey), settled: settledKey,
        requests: profiles.log, settles: settles.map(item => ({...item}))};
    },
    partState: partId => profiles.state(partId),
  };
}
