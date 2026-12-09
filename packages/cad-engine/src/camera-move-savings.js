// speed-up-cad-viewer-frames: per-frame work that cannot change the picture, skipped. Not one pixel changes, at rest or
// while the camera moves.
// - While the camera moves, a render skips the model tree's matrix walk (design Decision 1): a camera move moves no
//   part, stencil or cap. `moving()` (main.js) is read at every render. The tree is walked in full, moving or not, when
//   it is not current: after a model build, an object added under any group of the model, the cut changed (turned on
//   or off, a plane moved or turned: the caps take their pose from their plane), the cut's units rebuilt, or
//   `invalidate()`.
// - A hidden section stencil or cap skips its own matrix work while no cut is active (Decision 2). With a cut on,
//   three-cad-viewer's cull shows units from the camera on any render, so every unit is walked then.
// - A part's vertex-highlight points are drawn only while one of its corners is lit (Decision 3): unlit, the shader
//   discards every point anyway.
// three-cad-viewer 5.0.7 members read here (test/camera-move-savings.test.js finds them in the installed library):
// nestedGroup.{rootGroup, groups, highlight}, ObjectGroup.pickVertices, HighlightController._setBit, .clear and .data,
// clipping._capUnits (stencilGroups, capMeshes), renderer.localClippingEnabled.
// The rule for "the camera is moving" (design Decision 1), pure: a drag has moved, a touch move is live, a wheel or pinch
// step runs or a glide runs; never while the viewer's own animation runs or the explode slider is held, when parts move.
export const isCameraMoving = ({explodeHeld = false, animating = false, dragMoved = false, touching = false, stepping = false, gliding = false} = {}) =>
  !explodeHeld && !animating && (dragMoved || touching || stepping || gliding);

// runHover's early return (design Decision 5), pure: during a live camera drag or touch move with nothing hovered and no
// tree row previewed, there is no hover to clear.
export const hoverIdleDuringDrag = ({dragging = false, hovered = false, previewing = false} = {}) => dragging && !hovered && !previewing;

export function createCameraMoveSavings({viewer, moving = () => false}) {
  const counts = {skippedWalks: 0, fullWalks: 0};
  let rendering = 0;
  let current = false; // the tree was walked in full since it was built or last changed
  let cutAtWalk = null;
  let units = null;
  let lit = null; // {pointsOf: Map(vertex id -> Points), count: Map(Points -> lit corners), all: Points[]}
  let listening = [];
  const stale = () => { current = false; };
  const clipActive = () => Boolean(viewer.renderer?.localClippingEnabled);
  // three-cad-viewer's `clipping` is a getter that throws once the viewer has no rendered model.
  const clipping = () => { try { return viewer.clipping ?? null; } catch { return null; } };
  // The cut as the caps' poses read it: on or off, and each plane's normal and constant (PlaneMesh.updateMatrixWorld).
  const cutKey = () => {
    let key = clipActive() ? 'on' : 'off';
    for (const plane of clipping()?.clipPlanes ?? []) {
      key += `|${plane.normal.x},${plane.normal.y},${plane.normal.z},${plane.constant}`;
    }
    return key;
  };

  function wrapRenderer() {
    const renderer = viewer.renderer;
    if (typeof renderer?.render !== 'function' || renderer.cameraMoveSavings) return;
    const render = renderer.render;
    renderer.render = function (...args) {
      rendering += 1;
      try { return render.apply(this, args); } finally { rendering -= 1; }
    };
    renderer.cameraMoveSavings = true;
  }

  function skipWhileHidden(object) {
    if (!object || object.cameraMoveSavings) return;
    const own = object.updateMatrixWorld;
    object.updateMatrixWorld = function (force) {
      if (!this.visible && !clipActive()) return;
      own.call(this, force);
    };
    object.cameraMoveSavings = true;
  }

  // The cut's units, wrapped again whenever three-cad-viewer builds a new set (a new array).
  function syncUnits() {
    const now = clipping()?._capUnits;
    if (!Array.isArray(now) || now === units) return;
    units = now;
    for (const unit of units) {
      for (const group of unit.stencilGroups ?? []) skipWhileHidden(group);
      for (const cap of unit.capMeshes ?? []) skipWhileHidden(cap);
    }
    current = false;
  }

  function freeze(root) {
    if (root.cameraMoveSavings) return;
    const walk = root.updateMatrixWorld;
    root.updateMatrixWorld = function (force) {
      syncUnits();
      const cut = cutKey();
      if (cut !== cutAtWalk) current = false;
      if (rendering > 0 && current && moving()) { counts.skippedWalks += 1; return; }
      cutAtWalk = cut;
      walk.call(this, force);
      current = true;
      counts.fullWalks += 1;
    };
    root.cameraMoveSavings = true;
  }

  function listen(object) {
    if (!object?.addEventListener) return;
    object.addEventListener('childadded', stale);
    listening.push(object);
  }

  function show(points) { points.visible = lit.count.get(points) > 0; }

  function gatePoints(nested) {
    lit = null;
    const highlight = nested?.highlight;
    if (!highlight || typeof highlight._setBit !== 'function' || typeof highlight.clear !== 'function') return;
    const pointsOf = new Map();
    const count = new Map();
    const all = [];
    for (const group of Object.values(nested.groups ?? {})) {
      const geometry = group?.pickVertices?.geometry;
      const ids = geometry?.getAttribute?.('componentId')?.array;
      const points = ids && group.children.find(child => child.isPoints && child !== group.pickVertices && child.geometry === geometry);
      if (!points) continue;
      all.push(points);
      count.set(points, 0);
      for (const id of ids) pointsOf.set(id, points);
    }
    lit = {pointsOf, count, all};
    if (!highlight.cameraMoveSavings) {
      const setBit = highlight._setBit;
      highlight._setBit = function (id, bit, on) {
        const points = lit?.pointsOf.get(id);
        const before = points ? this.data?.[id] : 0;
        setBit.call(this, id, bit, on);
        if (!points) return;
        const after = this.data?.[id];
        if (Boolean(before) === Boolean(after)) return;
        lit.count.set(points, Math.max(0, lit.count.get(points) + (after ? 1 : -1)));
        show(points);
      };
      const clear = highlight.clear;
      highlight.clear = function (...args) {
        const result = clear.apply(this, args);
        if (lit) for (const points of lit.all) { lit.count.set(points, 0); show(points); }
        return result;
      };
      highlight.cameraMoveSavings = true;
    }
    // Corners lit before the gate (state set earlier in the same build) count from the state itself.
    for (const [id, points] of pointsOf) if (highlight.data?.[id]) count.set(points, count.get(points) + 1);
    for (const points of all) show(points);
  }

  // After every model build (main.js, before topologyFeedback.setModel).
  function installModel() {
    wrapRenderer();
    for (const object of listening) object.removeEventListener('childadded', stale);
    listening = [];
    current = false;
    cutAtWalk = null;
    units = null;
    const nested = viewer.nestedGroup;
    const root = nested?.rootGroup;
    if (!root) { lit = null; return; }
    freeze(root);
    // Every group of the model hears what is added under it: the parts, the assemblies, PlaneMeshes, the stencils.
    root.traverse(object => { if (object.isGroup) listen(object); });
    syncUnits();
    gatePoints(nested);
  }

  return {
    installModel,
    // A change under the model that the next render must draw even while the camera moves.
    invalidate: stale,
    counts,
    get current() { return current; },
    get litParts() { return lit ? lit.all.filter(points => points.visible).length : 0; },
  };
}
