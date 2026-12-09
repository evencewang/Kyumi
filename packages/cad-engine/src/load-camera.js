// Card 2.56 (CC131; PK9 A, 5.11b): a camera the host reads and loads a model with, so "‹ Back to Rev M" comes back to the
// view the person left (Onshape and SOLIDWORKS keep it). The shape is the pin's saved camera (pin-model.js
// normalizeCameraState, index.d.ts CameraState): position, target and up in world mm, the zoom and the projection. It is
// read from and put back through the snapshot Undo, Redo and Reset already keep and restore (main.js cameraSnapshot and
// applyCameraSnapshot): {position, target, up, zoom, ortho}.
import {normalizeCameraState, toXYZ} from './pin-model.js';

const tuple = value => [value.x, value.y, value.z];

// The camera on screen as a host reads it (viewer.commands.camera.get()): a fresh plain object, or null with none.
export function cameraStateOf(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return null;
  const xyz = value => (Array.isArray(value) && value.length === 3 ? toXYZ(value) : null);
  return normalizeCameraState({position: xyz(snapshot.position), target: xyz(snapshot.target), up: xyz(snapshot.up), zoom: snapshot.zoom,
    projection: snapshot.ortho ? 'orthographic' : 'perspective'});
}

// A LoadRequest's `camera`, read once when the load starts (a host changing its object later changes nothing): a clean
// copy, or null when it is missing or unusable. Never throws (a host's getter may).
export function loadCamera(request) {
  try { return normalizeCameraState(request?.camera); } catch { return null; }
}

// The snapshot a loaded model starts in, or null for the new-model camera (iso, fit). The projection is the camera's own;
// a camera with none opens in Settings' Open in. An orthographic camera needs its zoom (without one the view would not be
// the one saved); a perspective camera's distance is its position.
export function loadCameraSnapshot(state, {openInOrtho = true} = {}) {
  if (!state) return null;
  const ortho = state.projection ? state.projection === 'orthographic' : Boolean(openInOrtho);
  if (ortho && !(Number.isFinite(state.zoom) && state.zoom > 0)) return null;
  return {position: tuple(state.position), target: tuple(state.target), up: state.up ? tuple(state.up) : null,
    zoom: Number.isFinite(state.zoom) && state.zoom > 0 ? state.zoom : null, ortho};
}
