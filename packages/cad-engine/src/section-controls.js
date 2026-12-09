import {viewerTimers} from './lifecycle.js';
import {lengthFromMillimetres, lengthToMillimetres} from './cad-state.js';
import {SECTION_COLOURS} from './preferences.js';

const AXES = ['X', 'Y', 'Z'];
// Card U6 (turn 4 1I-b, 1V-a): the canvas axis colours, used when no choice is passed in.
export const AXIS_COLOURS = Object.freeze({X: 'blue', Y: 'green', Z: 'amber'});
const colourLabel = name => name.charAt(0).toUpperCase() + name.slice(1);

// The Disable cuts switch (card U6). On: the cuts are off and the planes that were on are remembered, so turning it
// off again brings them back. It can only be on when there is something to bring back, and it has nothing to do (so
// it is disabled) while no cut is on and none is remembered.
export function disableSwitchState({hasCuts, remembered}) {
  return {checked: !hasCuts && Boolean(remembered), disabled: !hasCuts && !remembered};
}
const axisIndex = axis => ({X: 0, Y: 1, Z: 2}[axis] ?? 0);
const clamp = (value, low, high) => Math.min(high, Math.max(low, Number(value) || 0));

export function dragCoordinate({startCoordinate, startPointer, pointer, screenAxis, min, max}) {
  const lengthSquared = screenAxis.x ** 2 + screenAxis.y ** 2;
  if (lengthSquared < 1e-12) return startCoordinate;
  const deltaX = pointer.x - startPointer.x;
  const deltaY = pointer.y - startPointer.y;
  const millimetres = (deltaX * screenAxis.x + deltaY * screenAxis.y) / lengthSquared;
  return clamp(startCoordinate + millimetres, min, max);
}

export function beginDragSession(controls, values) {
  const session = {...values, controls, controlsEnabled: controls?.enabled, closed: false};
  if (controls) controls.enabled = false;
  return session;
}

export function endDragSession(session) {
  if (!session || session.closed) return;
  if (session.controls) session.controls.enabled = session.controlsEnabled;
  session.closed = true;
}

function project(viewer, stage, point) {
  const camera = viewer.camera.getCamera();
  const canvasRect = viewer.getCanvas().getBoundingClientRect();
  const stageRect = stage.getBoundingClientRect();
  const projected = camera.position.clone().set(...point).project(camera);
  return {
    x: canvasRect.left - stageRect.left + (projected.x + 1) * canvasRect.width / 2,
    y: canvasRect.top - stageRect.top + (1 - projected.y) * canvasRect.height / 2,
    visible: projected.z >= -1 && projected.z <= 1,
  };
}

// Card L2 (port 2.2, 27.6A): `doc`, the viewer's own lookups (main.js passes its root-scoped document); the page by default.
export function createSectionController({viewer, effects, stage, units = 'mm', planeColours, onColoursChange, onChange, onDragStart, onDragEnd, doc = globalThis.document}) {
  // Review of 2.3: this viewer's timers (lifecycle.js viewerTimers), so dispose() cancels what is still queued.
  const {requestAnimationFrame, cancelAnimationFrame} = viewerTimers(doc);
  const document = doc;
  const panel = document.querySelector('#section-settings');
  const handle = document.querySelector('#section-drag-handle');
  const labels = Object.fromEntries(AXES.map(axis => [axis, document.querySelector(`[data-section-helper-label="${axis}"]`)]));
  let bounds = null;
  let active = false;
  let activeAxis = 'X';
  let mode = 'independent';
  let sourceMode = 'xyz';
  let face = {enabled:false,ref:null,originMm:null,anchorMm:null,normal:null,offsetMm:0,flip:false,sourceHidden:false};
  let showHelpers = true;
  let currentUnits = units;
  let frame = 0;
  let pendingPointer = null;
  let drag = null;
  let remembered = null;
  let swatchAxis = null;
  const planes = Object.fromEntries(AXES.map(axis => [axis, {
    enabled: false,
    coordinate: 0,
    flip: false,
    colourName: SECTION_COLOURS[planeColours?.[axis]] ? planeColours[axis] : AXIS_COLOURS[axis],
  }]));

  const row = axis => panel.querySelector(`[data-section-row="${axis}"]`);

  function settings() {
    return {
      activeAxis,
      mode,
      sourceMode,
      face:structuredClone(face),
      showHelpers,
      // The cuts Disable cuts will bring back ride in the snapshot, so Undo and Redo keep the switch able to restore
      // them (visual check U6, 1).
      remembered: remembered ? structuredClone(remembered) : null,
      planes: Object.fromEntries(AXES.map(axis => [axis, {
        enabled: planes[axis].enabled,
        coordinate: planes[axis].coordinate,
        flip: planes[axis].flip,
        color: SECTION_COLOURS[planes[axis].colourName],
      }])),
    };
  }

  function apply() {
    if (bounds) effects.setSection(settings());
    refreshOverlay();
  }

  // One row per plane (card U6): checkbox, colour dot (opens its swatches), "X plane" and the value in the unit.
  function syncRow(axis) {
    const axisRow = row(axis);
    const plane = planes[axis];
    const dot = axisRow.querySelector('[data-section-dot]');
    dot.style.setProperty('--x-plane', SECTION_COLOURS[plane.colourName]);
    dot.setAttribute('aria-label', `${axis} plane colour, ${colourLabel(plane.colourName)}`);
    dot.setAttribute('aria-expanded', String(swatchAxis === axis));
    axisRow.querySelector('[data-section-swatches]').hidden = swatchAxis !== axis;
    axisRow.querySelectorAll('[data-section-swatch]').forEach(button => {
      const on = button.dataset.sectionSwatch === plane.colourName;
      button.classList.toggle('s-selected', on);
      button.setAttribute('aria-pressed', String(on));
    });
    axisRow.querySelector('[data-section-active]').setAttribute('aria-pressed', String(activeAxis === axis));
    axisRow.classList.toggle('s-active', activeAxis === axis);
    if (!bounds) return;
    const index = axisIndex(axis);
    const number = axisRow.querySelector('[data-section-number]');
    const displayMin = lengthFromMillimetres(bounds.min[index], currentUnits);
    const displayMax = lengthFromMillimetres(bounds.max[index], currentUnits);
    number.min = String(displayMin);
    number.max = String(displayMax);
    const displayStep = Math.max((displayMax - displayMin) / 1000, 1e-6);
    // At least two decimals, as the canvas writes 7.25 and 0.00; finer when the part is small.
    const digits = Math.min(6, Math.max(2, Math.ceil(-Math.log10(displayStep))));
    let displayValue = lengthFromMillimetres(plane.coordinate, currentUnits);
    if (Math.abs(displayValue) < displayStep / 1000) displayValue = 0;
    number.step = 'any';
    number.value = displayValue.toFixed(digits);
    axisRow.querySelector('[data-section-unit]').textContent = currentUnits;
    axisRow.querySelector('[data-section-enabled]').checked = plane.enabled;
  }

  function sync() {
    AXES.forEach(syncRow);
    panel.querySelectorAll('[data-section-source]').forEach(button => {
      const selected = button.dataset.sectionSource === sourceMode;
      button.classList.toggle('s-active',selected);
      button.setAttribute('aria-pressed',String(selected));
    });
    panel.querySelector('#section-xyz-controls').hidden = sourceMode !== 'xyz';
    panel.querySelector('#section-face-controls').hidden = sourceMode !== 'face';
    panel.querySelector('#section-face-offset').value = String(lengthFromMillimetres(face.offsetMm,currentUnits));
    panel.querySelector('#section-face-unit').textContent = currentUnits;
    panel.querySelector('#section-face-flip').checked = face.flip;
    panel.querySelector('#section-face-status').textContent = face.enabled
      ? `Original planar face ${face.ref.partId}, face ${face.ref.index + 1}${face.sourceHidden ? ', source hidden' : ''}`
      : '';
    panel.querySelector('#section-show-planes').checked = showHelpers;
    // Flip acts on the active plane and names it; pressed while that plane keeps its other side.
    const flip = panel.querySelector('#section-flip');
    const flipped = planes[activeAxis].flip;
    panel.querySelector('#section-flip-label').textContent = `Flip ${activeAxis}`;
    flip.setAttribute('aria-pressed', String(flipped));
    flip.classList.toggle('s-active', flipped);
    flip.title = `Keep the other side of the ${activeAxis} plane`;
    panel.querySelector('#section-overlap').value = mode;
    const toggle = disableSwitchState({hasCuts: hasCuts(), remembered});
    const clear = panel.querySelector('#section-clear');
    clear.checked = toggle.checked;
    clear.disabled = toggle.disabled;
    const clearRow = panel.querySelector('#section-disable-row');
    clearRow.classList.toggle('is-disabled', toggle.disabled);
    clearRow.title = toggle.checked ? 'Turn off to bring the cuts back' : '';
    // A dead switch says why on screen, under the row (the x-row-reason pattern), not only in a tooltip.
    panel.querySelector('#section-disable-reason').textContent = '';
  }

  function hasCuts() {
    return sourceMode === 'face' ? face.enabled : AXES.some(axis => planes[axis].enabled);
  }

  function resetPlanes() {
    if (!bounds) return;
    remembered = null;
    swatchAxis = null;
    AXES.forEach(axis => {
      const index = axisIndex(axis);
      planes[axis].enabled = false;
      planes[axis].flip = false;
      planes[axis].coordinate = (bounds.min[index] + bounds.max[index]) / 2;
    });
    activeAxis = 'X';
    mode = 'independent';
    showHelpers = true;
    sync();
  }

  function setModel(nextBounds) {
    cancelDrag();
    bounds = nextBounds ? structuredClone(nextBounds) : null;
    remembered = null;
    swatchAxis = null;
    sourceMode = 'xyz';
    face = {enabled:false,ref:null,originMm:null,anchorMm:null,normal:null,offsetMm:0,flip:false,sourceHidden:false};
    if (bounds) resetPlanes();
    effects.clearSection();
    refreshOverlay();
  }

  function setActive(next) {
    active = Boolean(next);
    if (!active) {
      cancelDrag();
      if (swatchAxis) { swatchAxis = null; sync(); }
    } else {
      apply();
    }
    refreshOverlay();
  }

  function setUnits(nextUnits) {
    currentUnits = ['mm', 'cm', 'm', 'in'].includes(nextUnits) ? nextUnits : 'mm';
    sync();
  }

  function helperPoint(axis) {
    const point = bounds.centre.slice();
    point[axisIndex(axis)] = planes[axis].coordinate;
    return point;
  }

  function refreshOverlay() {
    if (!active || !bounds || !viewer.ready || !showHelpers || sourceMode === 'face') {
      handle.hidden = true;
      AXES.forEach(axis => { labels[axis].hidden = true; });
      return;
    }
    AXES.forEach(axis => {
      const label = labels[axis];
      const visible = planes[axis].enabled;
      label.hidden = !visible;
      if (!visible) return;
      const screen = project(viewer, stage, helperPoint(axis));
      label.hidden = !screen.visible;
      label.style.left = `${screen.x}px`;
      label.style.top = `${screen.y}px`;
      label.style.setProperty('--section-colour', SECTION_COLOURS[planes[axis].colourName]);
    });
    const plane = planes[activeAxis];
    handle.hidden = !plane.enabled;
    if (!plane.enabled) return;
    const screen = project(viewer, stage, helperPoint(activeAxis));
    handle.hidden = !screen.visible;
    handle.style.left = `${screen.x}px`;
    handle.style.top = `${screen.y}px`;
    handle.style.setProperty('--section-colour', SECTION_COLOURS[plane.colourName]);
    handle.dataset.axis = activeAxis;
    handle.setAttribute('aria-label', `Drag ${activeAxis} section plane along its axis`);
  }

  function finishFrame() {
    frame = 0;
    if (!drag || !pendingPointer) return;
    const plane = planes[drag.axis];
    plane.coordinate = dragCoordinate({
      startCoordinate: drag.startCoordinate,
      startPointer: drag.startPointer,
      pointer: pendingPointer,
      screenAxis: drag.screenAxis,
      min: bounds.min[axisIndex(drag.axis)],
      max: bounds.max[axisIndex(drag.axis)],
    });
    syncRow(drag.axis);
    apply();
  }

  function onPointerMove(event) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    pendingPointer = {x: event.clientX, y: event.clientY};
    if (!frame) frame = requestAnimationFrame(finishFrame);
  }

  function cancelDrag(event) {
    if (!drag || (event?.pointerId != null && event.pointerId !== drag.pointerId)) return;
    const before = drag.startCoordinate;
    const axis = drag.axis;
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    pendingPointer = null;
    const finished = drag;
    drag = null;
    if (handle.hasPointerCapture?.(finished.pointerId)) handle.releasePointerCapture(finished.pointerId);
    endDragSession(finished);
    handle.classList.remove('s-dragging');
    if (event?.type !== 'pointerup') {
      planes[axis].coordinate = before;
      syncRow(axis);
      apply();
    }
    onDragEnd?.(event?.type === 'pointerup');
  }

  function finishDrag(event) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    pendingPointer = {x: event.clientX, y: event.clientY};
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    finishFrame();
    onChange?.();
    cancelDrag(event);
  }

  function startDrag(event) {
    if (!bounds || !planes[activeAxis].enabled || event.button !== 0) return;
    event.preventDefault();
    const index = axisIndex(activeAxis);
    const point = helperPoint(activeAxis);
    const shifted = point.slice();
    const span = bounds.max[index] - bounds.min[index];
    if (span <= 0) return;
    shifted[index] += span;
    const origin = project(viewer, stage, point);
    const unit = project(viewer, stage, shifted);
    const projectedSpan = {x: unit.x - origin.x, y: unit.y - origin.y};
    if (projectedSpan.x ** 2 + projectedSpan.y ** 2 < 64) return;
    const screenAxis = {x: projectedSpan.x / span, y: projectedSpan.y / span};
    const controls = viewer.controls?.controls;
    drag = beginDragSession(controls, {
      axis: activeAxis,
      pointerId: event.pointerId,
      startCoordinate: planes[activeAxis].coordinate,
      startPointer: {x: event.clientX, y: event.clientY},
      screenAxis,
    });
    handle.setPointerCapture?.(event.pointerId);
    handle.classList.add('s-dragging');
    onDragStart?.();
  }

  const choose = axis => { activeAxis = axis; };
  // After a restore, Flip names a plane that is on when the remembered active one is off.
  const chooseOnPlane = () => { if (!planes[activeAxis].enabled) { const on = AXES.find(name => planes[name].enabled); if (on) activeAxis = on; } };
  for (const axis of AXES) {
    const axisRow = row(axis);
    axisRow.querySelector('[data-section-active]').addEventListener('click', () => { choose(axis); sync(); apply(); onChange?.(); });
    axisRow.querySelector('[data-section-enabled]').addEventListener('change', event => {
      planes[axis].enabled = event.target.checked;
      if (!planes[axis].enabled && drag?.axis === axis) cancelDrag();
      if (planes[axis].enabled) { choose(axis); remembered = null; }
      // Turning the active plane off hands Flip to a plane still on, so it never names a plane that is off.
      else if (activeAxis === axis) { const next = AXES.find(name => planes[name].enabled); if (next) choose(next); }
      sync(); apply(); onChange?.();
    });
    axisRow.querySelector('[data-section-dot]').addEventListener('click', () => {
      swatchAxis = swatchAxis === axis ? null : axis;
      sync();
    });
    axisRow.querySelectorAll('[data-section-swatch]').forEach(button => {
      button.querySelector('.x-swatch-disc')?.style.setProperty('background', SECTION_COLOURS[button.dataset.sectionSwatch]);
      button.addEventListener('click', () => {
        planes[axis].colourName = SECTION_COLOURS[button.dataset.sectionSwatch] ? button.dataset.sectionSwatch : AXIS_COLOURS[axis];
        swatchAxis = null;
        onColoursChange?.(Object.fromEntries(AXES.map(name => [name, planes[name].colourName])));
        sync(); apply(); onChange?.();
        axisRow.querySelector('[data-section-dot]').focus?.();
      });
    });
    const number = axisRow.querySelector('[data-section-number]');
    // Typing into a plane's value makes it the active plane, so Flip names it.
    // Only a plane that is on: tabbing through an off plane's value never hands Flip to it (review 2).
    number.addEventListener('focus', () => { if (activeAxis !== axis && planes[axis].enabled) { choose(axis); sync(); apply(); } });
    number.addEventListener('change', event => {
      if (!bounds) return;
      const index = axisIndex(axis);
      const typed = String(event.target.value).trim();
      const value = typed === '' ? NaN : lengthToMillimetres(Number(typed), currentUnits);
      if (Number.isFinite(value)) planes[axis].coordinate = clamp(value, bounds.min[index], bounds.max[index]);
      if (planes[axis].enabled) choose(axis);
      sync(); apply(); onChange?.();
    });
  }
  panel.querySelector('#section-flip').addEventListener('click', () => {
    planes[activeAxis].flip = !planes[activeAxis].flip;
    sync(); apply(); onChange?.();
  });
  panel.querySelector('#section-overlap').addEventListener('change', event => {
    mode = event.target.value === 'overlap' ? 'overlap' : 'independent';
    sync(); apply(); onChange?.();
  });
  panel.querySelector('#section-clear').addEventListener('change', event => {
    if (event.target.checked) disableCuts(); else restoreCuts();
  });

  function disableCuts() {
    // A drag in progress ends first (its coordinate goes back), so what is remembered is the settled cut (review 7).
    cancelDrag();
    if (hasCuts()) remembered = {planes: Object.fromEntries(AXES.map(axis => [axis, planes[axis].enabled])), face: face.enabled};
    AXES.forEach(axis => { planes[axis].enabled = false; });
    face.enabled = false;
    sync(); apply(); onChange?.();
  }

  function restoreCuts() {
    const back = remembered;
    remembered = null;
    if (back) {
      AXES.forEach(axis => { planes[axis].enabled = Boolean(back.planes[axis]); });
      face.enabled = Boolean(back.face && face.ref && face.originMm && face.normal);
      chooseOnPlane();
    }
    sync(); apply(); onChange?.();
  }

  panel.querySelectorAll('[data-section-source]').forEach(button => button.addEventListener('click', () => {
    sourceMode = button.dataset.sectionSource;
    sync(); apply(); onChange?.();
  }));
  panel.querySelector('#section-face-offset').addEventListener('change', event => {
    const value = event.target.value.trim() === '' ? NaN : lengthToMillimetres(Number(event.target.value),currentUnits);
    if (Number.isFinite(value)) face.offsetMm = value;
    sync(); apply(); onChange?.();
  });
  panel.querySelector('#section-face-flip').addEventListener('change', event => {
    face.flip = event.target.checked;
    sync(); apply(); onChange?.();
  });
  panel.querySelector('#section-show-planes').addEventListener('change', event => {
    showHelpers = event.target.checked;
    if (!showHelpers) cancelDrag();
    apply(); onChange?.();
  });
  handle.addEventListener('pointerdown', startDrag);
  handle.addEventListener('pointermove', onPointerMove);
  handle.addEventListener('pointerup', finishDrag);
  handle.addEventListener('pointercancel', cancelDrag);
  handle.addEventListener('lostpointercapture', cancelDrag);

  sync();
  return {
    setModel,
    setActive,
    setUnits,
    refreshOverlay,
    reset() { resetPlanes(); apply(); onChange?.(); },
    // Card L21 (port 2.11): Reset to defaults puts the plane colours back (a setting, not an Undo step).
    setPlaneColours(colours) {
      for (const axis of AXES) planes[axis].colourName = SECTION_COLOURS[colours?.[axis]] ? colours[axis] : AXIS_COLOURS[axis];
      sync(); apply();
    },
    disableCuts,
    restoreCuts,
    setFacePlane(plane) {
      if (!bounds || !plane) return;
      face = {...face,...structuredClone(plane),enabled:true,offsetMm:0,flip:false,sourceHidden:false};
      remembered = null;
      sourceMode = 'face'; sync(); apply(); onChange?.();
    },
    setSourceHidden(partId,hidden) {
      if (face.ref?.partId !== partId || face.sourceHidden === Boolean(hidden)) return;
      face.sourceHidden = Boolean(hidden); sync();
    },
    setState(next) {
      cancelDrag();
      if (!bounds || !next) return;
      remembered = next.remembered?.planes ? structuredClone(next.remembered) : null;
      activeAxis = AXES.includes(next.activeAxis) ? next.activeAxis : 'X';
      mode = next.mode === 'overlap' ? 'overlap' : 'independent';
      sourceMode = next.sourceMode === 'face' ? 'face' : 'xyz';
      face = next.face?.ref && next.face.originMm && next.face.normal ? structuredClone(next.face)
        : {enabled:false,ref:null,originMm:null,anchorMm:null,normal:null,offsetMm:0,flip:false,sourceHidden:false};
      showHelpers = Boolean(next.showHelpers);
      for (const axis of AXES) {
        const source = next.planes?.[axis] || {};
        planes[axis].enabled = Boolean(source.enabled);
        planes[axis].coordinate = clamp(source.coordinate, bounds.min[axisIndex(axis)], bounds.max[axisIndex(axis)]);
        planes[axis].flip = Boolean(source.flip);
        planes[axis].colourName = Object.entries(SECTION_COLOURS).find(([, color]) => color === source.color)?.[0] || planes[axis].colourName;
      }
      chooseOnPlane();
      sync(); apply();
    },
    cancelDrag,
    reapply() { if (bounds && hasCuts()) { apply(); return true; } return false; },
    handleEscape() { if (!drag) return false; cancelDrag(); return true; },
    get dragging() { return Boolean(drag); },
    get hasCuts() { return hasCuts(); },
    get cutsRemembered() { return Boolean(remembered); },
    get state() { return structuredClone(settings()); },
  };
}
