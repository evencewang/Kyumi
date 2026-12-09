// view-cube-axes G3 (design.md 3; the picked page kyumi/fix/viewer-fixes-2026-10-18/mockups/05/picked/live, cube-live.js
// and final.js LOCKED): the view cube's look. A chamfered cube of 26 pieces (6 faces, 12 edge strips, 8 corner triangles
// drawn as SVG shapes) in CSS 3D with facet lines, a fixed light, a soft shadow and the body tone (--x-body), face labels
// by the orientation's frame, X, Y, Z from its corner and the C10A navigation arrows (chevrons and two turn arrows).
//
// Everything is built in the mockup's 300-unit box and drawn at the box's size by one transform (scale(box / 300)). The
// mockup drew its 90-unit slot 2.2 times inside that box; here the slot's numbers are taken into the box once (SLOT), so
// there is no second scale and no CSS zoom. The cube shows the camera's view of model space: its pieces carry model
// directions, so the face on the +F side is Front whatever the frame, and each face's text stands upright in that face's
// named view (camera-moves.js poseFrom: Top and Bottom by their rules).
//
// G3 is the look; hover tints come from the stylesheet. G4 is the behaviour (below createViewCube's helpers): a piece's
// click glides to its view and fits, a drag turns the camera by the Rotate style (Orbit spins about Up and tilts, never
// rolling; Trackball turns as a trackball without drift), the arrows turn and hold, the
// press sinks and the nearest view tints; the box keeps the wheel, pinch and right-drags to itself. Cube Settings is G5's
// (the onMenu hook).

import {orientationFrame, POLE_TILT, poseFrom, VIEW_FACES, viewFaces, viewFor} from './camera-moves.js';
import {viewerTimers} from './lifecycle.js';
import {secondaryPress} from './mouse-scheme.js';

// The picked page's numbers (final.js LOCKED), in the mockup's slot units unless named otherwise.
export const CUBE_BOX = 300; // the box the cube, X Y Z and the arrows are drawn in
export const SLOT = 2.2; // the mockup's slot scale, taken into the box's units
const SLOT_UNITS = 90; // the mockup's slot
const CUBE = 46; // the cube's side
const CHAMFER = 7;
const TRI_SHRINK = 0.55; // the corner fill inside its facet line
const AXIS_LENGTH = 50;
// C10A arrows, in the box's units: turn arrows (width, head, radius, span, centre), rounded chevrons on their own circle.
const ARROW = Object.freeze({width: 10, head: 12, radius: 121, span: 45, centre: 135, chevronRadius: 126, chevronOffset: -3, chevronSize: 1.35});
const ARC_HIT = 24; // the turn arrows' whole curve takes the pointer, a band this wide
// The fixed key light in view space (upper left, towards you): faces darken as they turn away from it.
const VIEW_LIGHT = (() => { const v = [-0.45, 0.6, 0.66], l = Math.hypot(...v); return v.map(x => x / l); })();

// Size (design.md 3, README "Size slider (20 Oct)"): the slider value v, -1 to 1, gives 50% to 150% with 100% in the
// middle, even steps per half. The box is 177 px at 100% (1.3 times today's 90 px cube's look), 83 px on a phone.
export const BOX_PX = 177;
export const PHONE_BOX_PX = 83;
export const SIZE_FLOOR = 0.5;
export const SIZE_HEIGHT_SHARE = 0.3;
const clampSize = value => { const v = Number(value); return Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0; };
export const sizeWant = value => 1 + 0.5 * clampSize(value);
// The drawn size: the wanted factor capped by 30% of the stage's height and by `room` (the widest box, in px, that keeps
// the bottom pill from lifting; Infinity where there is no pill to keep, as on a phone), never under 50%. Returns
// {want, cap, k, box} with `box` the box's side in whole px.
export function cubeBox({value = 0, phone = false, stageHeight = Infinity, room = Infinity} = {}) {
  const base = phone ? PHONE_BOX_PX : BOX_PX;
  const want = sizeWant(value);
  const byHeight = Number.isFinite(stageHeight) && stageHeight > 0 ? SIZE_HEIGHT_SHARE * stageHeight / base : Infinity;
  const byRoom = Number.isFinite(room) ? Math.max(0, room) / base : Infinity;
  const cap = Math.max(SIZE_FLOOR, Math.min(byHeight, byRoom));
  const k = Math.min(want, cap);
  // Checkpoint 4 fix 3: a box stopped by the room never rounds past it (half a pixel more would lift the pill).
  const box = Math.round(base * k);
  return {want, cap, k, box: Number.isFinite(room) && box > room && room >= base * SIZE_FLOOR ? Math.floor(room) : box};
}
// The widest cube box (px) that keeps the bottom slot at least `pillWidth` wide (pill.js pillLifts). The slot's left is
// the cube's side (inset + box + inset); its right is the larger of that and `rightOther` (the side card and the view
// pill's column). `container` is the slot's left + width + right.
export function pillRoom({container, inset, pillWidth, rightOther = 0}) {
  if (![container, inset, pillWidth, rightOther].every(Number.isFinite) || !(pillWidth > 0)) return Infinity;
  const both = (container - 4 * inset - pillWidth) / 2;
  if (both >= rightOther - 2 * inset) return both;
  return container - 2 * inset - rightOther - pillWidth;
}

// ---------- vectors (model frame) ----------
const add = (a, b) => a.map((v, i) => v + b[i]);
const sub = (a, b) => a.map((v, i) => v - b[i]);
const mul = (a, k) => a.map(v => v * k);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = a => Math.hypot(...a);
const norm = a => mul(a, 1 / len(a));
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const css = p => [p[0], -p[1], p[2]]; // model -> CSS (y down)
const fix = v => Math.abs(v) < 1e-12 ? 0 : v;

// The camera's world -> view rotation as rows (the camera's right, up and back in model space) from its quaternion
// [x, y, z, w] (three's: camera local -> world).
export function viewRows(quaternion) {
  const [x, y, z, w] = quaternion;
  return [
    [1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w)],
    [2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w)],
    [2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y)],
  ];
}
// CSS-local -> screen: S · V · D (S and D flip y), as matrix3d's 16 numbers (column-major).
export function cubeMatrix(quaternion) {
  const m = viewRows(quaternion);
  const M = [[m[0][0], -m[0][1], m[0][2]], [-m[1][0], m[1][1], -m[1][2]], [m[2][0], -m[2][1], m[2][2]]];
  return [M[0][0], M[1][0], M[2][0], 0, M[0][1], M[1][1], M[2][1], 0, M[0][2], M[1][2], M[2][2], 0, 0, 0, 0, 1].map(fix);
}

// ---------- the 26 pieces ----------
const FACE_SIDES = {front: ['F', 1], back: ['F', -1], right: ['R', 1], left: ['R', -1], top: ['U', 1], bottom: ['U', -1]};
const FACE_LABELS = {front: 'Front', back: 'Back', right: 'Right', left: 'Left', top: 'Top', bottom: 'Bottom'};
// The named view a model direction (each component -1, 0 or 1) looks from in the frame: its faces, canonical order.
export function viewOfDirection(direction, frame) {
  const faces = VIEW_FACES.filter(face => { const [axis, sign] = FACE_SIDES[face]; return dot(direction, frame[axis]) * sign > 0.5; });
  return viewFaces(faces.join('-'))?.join('-') || null;
}
// The pieces for a frame ({up, front} or an orientationFrame): 6 faces (each with its label, and its text's right `u`
// and down `v` in model space, upright in its own named view), 12 edges and 8 corners, each with its model direction
// and the named view it stands for.
export function cubePieces(orientation) {
  const frame = orientationFrame(orientation);
  const pieces = [];
  const axes = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let i = 0; i < 3; i++) for (const s of [1, -1]) {
    const dir = mul(axes[i], s).map(fix);
    const view = viewOfDirection(dir, frame);
    const pose = poseFrom(dir, frame);
    pieces.push({kind: 'face', dir, view, label: FACE_LABELS[view], u: pose.right.map(fix), v: mul(pose.screenUp, -1).map(fix)});
  }
  for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) for (const si of [1, -1]) for (const sj of [1, -1]) {
    const dir = add(mul(axes[i], si), mul(axes[j], sj)).map(fix);
    pieces.push({kind: 'edge', dir, view: viewOfDirection(dir, frame), i, j, si, sj});
  }
  for (const sx of [1, -1]) for (const sy of [1, -1]) for (const sz of [1, -1]) {
    const dir = [sx, sy, sz];
    pieces.push({kind: 'corner', dir, view: viewOfDirection(dir, frame)});
  }
  return pieces;
}

// Triangle points shrunk towards the incentre by d (the line around a corner cut).
function shrink(P, d) {
  const [A, B, C] = P, a = Math.hypot(B[0] - C[0], B[1] - C[1]), b = Math.hypot(C[0] - A[0], C[1] - A[1]), c = Math.hypot(A[0] - B[0], A[1] - B[1]);
  const per = a + b + c, I = [(a * A[0] + b * B[0] + c * C[0]) / per, (a * A[1] + b * B[1] + c * C[1]) / per];
  const area = Math.abs((B[0] - A[0]) * (C[1] - A[1]) - (C[0] - A[0]) * (B[1] - A[1])) / 2, r = area / (per / 2);
  const k = Math.max(0, (r - d) / r);
  return P.map(p => [I[0] + (p[0] - I[0]) * k, I[1] + (p[1] - I[1]) * k]);
}
const n3 = v => Number(v.toFixed(4));
function place(el, p0, u, v, w, h, size) {
  const n = cross(u, v), t = add(p0, [size / 2, size / 2, 0]);
  el.style.width = `${n3(w)}px`;
  el.style.height = `${n3(h)}px`;
  el.style.transform = `matrix3d(${[...u, 0, ...v, 0, ...n, 0, ...t, 1].map(value => n3(fix(value))).join(',')})`;
}

// Draws the pieces into `host` (the cube's 3D element). Returns [{el, ...piece}].
function buildCube(doc, host, pieces) {
  host.replaceChildren();
  const size = CUBE * SLOT, h = size / 2, c = CHAMFER * SLOT, a = h - c;
  const out = [];
  const make = piece => {
    const el = doc.createElement('div');
    el.className = `vc-piece vc-${piece.kind}`;
    el.dataset.dir = piece.dir.join(',');
    if (piece.view) el.dataset.view = piece.view;
    host.append(el);
    out.push({...piece, el});
    return el;
  };
  for (const piece of pieces) {
    if (piece.kind === 'face') {
      const el = make(piece);
      const label = doc.createElement('span');
      label.className = 'vc-label';
      label.textContent = piece.label;
      el.append(label);
      const p0 = add(mul(piece.dir, h), add(mul(piece.u, -a), mul(piece.v, -a)));
      place(el, css(p0), css(piece.u), css(piece.v), 2 * a, 2 * a, size);
    } else if (piece.kind === 'edge') {
      const {i, j, si, sj} = piece;
      const unitAxis = k => [0, 1, 2].map(index => (index === k ? 1 : 0));
      const n1 = mul(unitAxis(i), si), n2 = mul(unitAxis(j), sj), t = unitAxis(3 - i - j);
      const q1 = add(mul(n1, h), mul(n2, a)), q2 = add(mul(n1, a), mul(n2, h));
      let u = css(t), p0 = sub(css(q1), mul(u, a));
      const v = norm(sub(css(q2), css(q1)));
      if (dot(cross(u, v), css(piece.dir)) < 0) { u = mul(u, -1); p0 = add(css(q1), mul(css(t), a)); }
      place(make(piece), p0, u, v, 2 * a, c * Math.SQRT2, size);
    } else {
      const [sx, sy, sz] = piece.dir;
      let px = css([sx * h, sy * a, sz * a]), py = css([sx * a, sy * h, sz * a]);
      const pz = css([sx * a, sy * a, sz * h]);
      if (dot(cross(sub(py, px), sub(pz, px)), css(piece.dir)) < 0) [px, py] = [py, px];
      const base = sub(py, px), L = len(base), u = norm(base), w = sub(pz, px), ax = dot(w, u);
      const perp = sub(w, mul(u, ax)), H = len(perp), v = norm(perp);
      const el = make(piece);
      const tri = [[0, 0], [L, 0], [ax, H]];
      // An SVG shape, not a clip-path: Chrome drops a clip-pathed element turned in 3D at some angles (the Front view
      // lost all four corners, 19 Oct). The outer triangle is the facet line, the inner one the fill; only the shapes
      // take the pointer, so the element's square corners never steal a hover from a neighbour.
      const pts = P => P.map(p => `${p[0].toFixed(3)},${p[1].toFixed(3)}`).join(' ');
      el.innerHTML = `<svg class="vc-tri" width="${n3(L)}" height="${n3(H)}" viewBox="0 0 ${n3(L)} ${n3(H)}" aria-hidden="true"><polygon class="vc-tri-line" points="${pts(tri)}"/><polygon class="vc-tri-fill" points="${pts(shrink(tri, TRI_SHRINK * SLOT))}"/></svg>`;
      place(el, px, u, v, L, H, size);
    }
  }
  return out;
}

// The C10A arrows in the 300-unit box: four rounded chevrons on their circle, and the two turn arrows lying on the
// arrows' circle, heads towards the bottom chevron. Each is a group with data-arrow (n, e, s, w; l and r roll).
export function arrowsSvg() {
  const c = CUBE_BOX / 2, RAD = Math.PI / 180, R = ARROW.radius, w = ARROW.width, head = ARROW.head;
  const pt = (deg, r) => [c + r * Math.cos(deg * RAD), c + r * Math.sin(deg * RAD)];
  const f = p => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`;
  const band = (from, to) => {
    const dir = to > from ? 1 : -1, stop = to - dir * (head * 0.75) / (R * RAD), outer = [], inner = [];
    for (let i = 0; i <= 24; i++) { const a = from + (stop - from) * i / 24; outer.push(pt(a, R + w / 2)); inner.push(pt(a, R - w / 2)); }
    const hw = Math.max(w * 1.9, 9), tip = pt(to, R);
    return `M${outer.map(f).join(' L')} L${f(pt(stop, R + hw / 2))} L${f(tip)} L${f(pt(stop, R - hw / 2))} L${inner.reverse().map(f).join(' L')} Z`;
  };
  const arcLine = (from, to) => `M${f(pt(from, R))} A${R} ${R} 0 0 ${to > from ? 1 : 0} ${f(pt(to, R))}`;
  const chevron = 'M-5 -6 Q-5 -9.5 -2 -7.5 L5 -1.5 Q7 0 5 1.5 L-2 7.5 Q-5 9.5 -5 6 Z'; // 'rounded', pointing along +x
  let out = '';
  for (const [k, d] of [['n', -90], ['e', 0], ['s', 90], ['w', 180]]) {
    const [x, y] = pt(d, ARROW.chevronRadius + ARROW.chevronOffset);
    out += `<g class="vc-arrow vc-chevron" data-arrow="${k}"><circle class="vc-arrow-hit" cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="${(15 * ARROW.chevronSize).toFixed(2)}"/><path class="vc-arrow-shape" transform="translate(${x.toFixed(2)} ${y.toFixed(2)}) rotate(${d}) scale(${ARROW.chevronSize})" d="${chevron}"/></g>`;
  }
  const half = ARROW.span / 2, from = ARROW.centre + half, to = ARROW.centre - half;
  for (const [a, b] of [[from, to], [180 - from, 180 - to]]) {
    const k = a > b ? 'l' : 'r';
    out += `<g class="vc-arrow vc-roll" data-arrow="${k}"><path class="vc-arc-hit" d="${arcLine(a, b)}"/><path class="vc-arrow-shape" d="${band(a, b)}"/></g>`;
  }
  return out;
}

// X, Y, Z from the cube's (-X, -Y, -Z) corner, in the mockup slot's 90 units (the triad's own viewBox), as the
// viewer's axis colours; an arrow shorter than 4 units on screen (looking along it) is not drawn.
export function triadSvg(matrix) {
  const h = CUBE / 2 - CHAMFER * 0.6, L = AXIS_LENGTH, ctr = SLOT_UNITS / 2, m = matrix;
  const p = ([x, y, z]) => [ctr + m[0] * x + m[4] * y + m[8] * z, ctr + m[1] * x + m[5] * y + m[9] * z];
  const r = v => Number(v.toFixed(3));
  const o = p([-h, h, -h]);
  const ends = {x: p([-h + L, h, -h]), y: p([-h, h - L, -h]), z: p([-h, h, -h + L])};
  return Object.entries(ends).map(([k, e]) => {
    const dx = e[0] - o[0], dy = e[1] - o[1], d = Math.hypot(dx, dy);
    if (d < 4) return '';
    const ux = dx / d, uy = dy / d;
    const head = `M${r(e[0])} ${r(e[1])} L${r(e[0] - ux * 5 - uy * 2.6)} ${r(e[1] - uy * 5 + ux * 2.6)} L${r(e[0] - ux * 5 + uy * 2.6)} ${r(e[1] - uy * 5 - ux * 2.6)} Z`;
    return `<g class="vc-axis vc-axis-${k}"><line x1="${r(o[0])}" y1="${r(o[1])}" x2="${r(e[0] - ux * 4)}" y2="${r(e[1] - uy * 4)}"/><path d="${head}"/><text x="${r(e[0] + ux * 6)}" y="${r(e[1] + uy * 6 + 2.6)}">${k.toUpperCase()}</text></g>`;
  }).join('');
}

// The piece's tone under the fixed light (0 lit, 1 away), from the camera's view rows.
export const pieceTone = (rows, dir) => {
  const d = norm(dir), nv = [dot(rows[0], d), dot(rows[1], d), dot(rows[2], d)];
  return (1 - dot(nv, VIEW_LIGHT)) / 2;
};

// ---------- G4: the cube's behaviour (cube-live.js dragStep trackball-pi, wireHold, ARROWS, turnBy, glideTo) ----------
// Quaternions are three's [x, y, z, w], the camera's rotation (camera local -> world): its local x is the screen's right,
// y the screen's up, z the back (from the target to the camera). A turn of the model by `angle` about a view axis (x right,
// y up, z towards the viewer; the right-hand way) is the camera turned by -angle about that axis in its own frame.
const qmul = (a, b) => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
const qaxis = (axis, angle) => { const n = norm(axis), s = Math.sin(angle / 2); return [n[0] * s, n[1] * s, n[2] * s, Math.cos(angle / 2)]; };
const qnorm = q => { const l = Math.hypot(...q) || 1; return q.map(v => v / l); };
const quaternion4 = q => Array.isArray(q) && q.length === 4 && q.every(Number.isFinite);
// A camera-local vector in model space.
export function rotateBy([x, y, z, w], v) {
  const [vx, vy, vz] = v;
  const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx);
  return [vx + w * tx + (y * tz - z * ty), vy + w * ty + (z * tx - x * tz), vz + w * tz + (x * ty - y * tx)];
}
// The angle (radians) between two camera rotations.
export const turnAngle = (a, b) => 2 * Math.acos(Math.min(1, Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3])));
// The camera rotation after the model turns `angle` about the view axis `axis` (cube-live.js `turned`).
export const turnedView = (quaternion, axis, angle) => qnorm(qmul(quaternion, qaxis(axis, -angle)));

// The picked page's values (tasks.md "Shared values"): the drag turns K = 2 pi / 800 per px times 1.41 (not Orbit speed),
// stops 0.02 rad short of the poles (the frame's Up), and becomes a drag after 3 px; a hold turns after 300 ms at 60 deg/s;
// a chevron or turn arrow turns 15 deg (a chevron 90 deg with Shift held at the press); the nearest view tints for 700 ms.
export const DRAG_K = 2 * Math.PI / 800 * 1.41;
export const POLE_STOP = 0.02;
export const DRAG_PX = 3;
export const HOLD_MS = 300;
export const HOLD_SPEED = Math.PI / 3; // radians per second
export const STEP_DEG = 15;
export const SHIFT_DEG = 90;
export const NEAR_MS = 700;
export const LONG_PRESS_MS = 500;
export const LONG_PRESS_MOVE_PX = 8;
// Checkpoint 4 fix 2: how long after the long-press's release its mouse events and click are still swallowed, and which.
export const RELEASE_GUARD_MS = 400;
const RELEASE_GUARDED = ['mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu', 'mouseover', 'mouseenter'];
export const FADE_MS = 120;
// The arrows' turns (cube-live.js ARROWS): the model turns the way the arrow points, about a view axis.
export const ARROWS = Object.freeze({
  n: {axis: [1, 0, 0], sign: -1}, s: {axis: [1, 0, 0], sign: 1},
  w: {axis: [0, 1, 0], sign: -1}, e: {axis: [0, 1, 0], sign: 1},
  l: {axis: [0, 0, 1], sign: 1}, r: {axis: [0, 0, 1], sign: -1},
});
export const arrowTurn = (quaternion, arrow, degrees) => {
  const a = ARROWS[arrow];
  return a ? turnedView(quaternion, a.axis, a.sign * degrees * Math.PI / 180) : null;
};

const DEFAULT_FRAME_U = Object.freeze({U: Object.freeze([0, 0, 1])});

// The pole stop shared by both drag styles: `turnAt(a)` is the camera rotation after a turn of `a` (0 to `angle`) along the
// drag's path. The view direction stays `pole` rad off U and -U: the turn stops where the drag would carry it closer, and
// turning back or away stays free (cube-live.js dragStep 'trackball-pi').
function poleStopped(turnAt, angle, U, pole) {
  const lim = Math.cos(pole);
  const near = a => Math.abs(dot(rotateBy(turnAt(a), [0, 0, 1]), U));
  const N = Math.max(8, Math.ceil(angle / 0.01)); // steps finer than the 0.04 rad cone, so a pass through it is seen
  let prev = near(0), good = 0;
  for (let i = 1; i <= N; i++) {
    const a = angle * i / N, f = near(a);
    if (f > lim && f > prev) {
      if (prev <= lim) { let lo = good, hi = a; for (let j = 0; j < 24; j++) { const mid = (lo + hi) / 2; if (near(mid) <= lim) lo = mid; else hi = mid; } good = lo; }
      break;
    }
    good = a; prev = f;
  }
  return good;
}

// One drag step, trackball without drift (cube-live.js dragStep 'trackball-pi'; Rotate style Trackball): the turn comes
// from the whole drag since the press (DX, DY in screen px, y down), so going back undoes it. With `up` (the frame's U)
// the view direction stays `pole` rad off Up and Down.
export function dragTurn(start, DX, DY, {k = DRAG_K, up = null, pole = POLE_STOP} = {}) {
  const m = Math.hypot(DX, DY);
  if (!m || !quaternion4(start)) return quaternion4(start) ? [...start] : null;
  const axis = [DY / m, DX / m, 0];
  let angle = m * k;
  if (up) angle = poleStopped(a => turnedView(start, axis, a), angle, norm(up), pole);
  return turnedView(start, axis, angle);
}

// One drag step in Rotate style Orbit (Jimmy 21 Oct "Cube follows Rotate style"; cube-live.js dragStep 'orbit' with the
// frame's U for the model's up): across, the model spins about U; up and down, it tilts about the screen's right, kept
// `pole` rad off the poles. It never rolls (an unrolled start stays unrolled, so cubePose keeps U as the camera's up),
// and, as the trackball, it comes from the whole drag since the press, so dragging back returns to the start.
export function orbitTurn(start, DX, DY, {k = DRAG_K, up = DEFAULT_FRAME_U.U, pole = POLE_STOP} = {}) {
  if (!quaternion4(start)) return null;
  if (!DX && !DY) return [...start];
  const U = norm(up || DEFAULT_FRAME_U.U);
  // The model turned by DX k about U is the camera turned by -DX k about U (a model-space axis: on the left).
  const spun = DX ? qnorm(qmul(qaxis(U, -DX * k), start)) : start;
  if (!DY) return spun;
  const sign = Math.sign(DY), tilt = a => turnedView(spun, [1, 0, 0], sign * a);
  return tilt(poleStopped(tilt, Math.abs(DY) * k, U, pole));
}

// The camera pose for a rotation, `distance` from `target` ({position, target, quaternion, up}, as camera-nav.js place
// takes it). An unrolled view (its right square to U, U not below the screen) keeps the frame's U as the camera's up, so
// Orbit still turns about the model's Up afterwards; looking straight along U it sits POLE_TILT off, as viewFor does, so
// the look-at with up U gives the same screen up. A rolled view takes its screen up as the camera's up (as a trackball
// turn does).
export function cubePose(quaternion, {target, distance, frame = DEFAULT_FRAME_U}) {
  const q = qnorm(quaternion);
  const back = rotateBy(q, [0, 0, 1]), screenUp = rotateBy(q, [0, 1, 0]), right = rotateBy(q, [1, 0, 0]);
  const U = frame?.U || [0, 0, 1];
  const reach = Number.isFinite(distance) && distance > 0 ? distance : 1;
  const unrolled = Math.abs(dot(right, U)) < 1e-6 && dot(screenUp, U) > -1e-9;
  let seat = back, up = screenUp;
  if (unrolled) {
    const along = dot(back, U);
    if (Math.abs(along) > 1 - 1e-9) seat = norm(back.map((v, i) => v - Math.sign(along) * POLE_TILT * screenUp[i]));
    up = [...U];
  }
  return {position: target.map((v, i) => v + seat[i] * reach), target: [...target], quaternion: q, up: up.map(fix)};
}

// The widget in `host` (the cube's aside in #cube-slot).
// `camera` (main.js) moves the real camera:
//   ready()           a model is shown and the viewer can move;
//   quaternion()      the camera's rotation now;
//   gliding()         the cube's own last glide still runs (its pending target is where the camera is going);
//   motion()          'glide', 'jump' (Smooth camera moves off) or 'reduced' (the system asks for reduced motion);
//   pick(view)        a piece's click: glide to the named view (camera-moves.js viewFor) and fit the model;
//   turnTo(q, {glide}) put the rotation on the camera about its target (from the pending glide's end while gliding), gliding
//                      or at once (a drag or a hold);
//   start() / end()   a drag or a hold begins (glides and flights stop) and ends;
//   style()           the Rotate style the viewer runs ('orbit' or 'trackball'), read as each drag starts (absent: trackball).
// `onMenu({x, y, how, focus})`: a secondary press in the box ('right-click' on release, however far it moved; 'ctrl-click', Mac
// Ctrl+click; 'long-press', a touch held 500 ms without moving 8 px, its click swallowed); nothing turns for it. G5b: `focus`
// is the element that had focus when the press began (the press itself may move it), so Escape gives it back. The menu
// key is the viewer's (main.js): it opens Cube Settings only while the pointer rests over the box (menuKeyPoint).
export function createViewCube({host, doc = host.ownerDocument, camera = null, onMenu = () => {}, isMac = false,
  timers = viewerTimers(doc), now = () => globalThis.performance?.now?.() ?? Date.now()} = {}) {
  const win = doc.defaultView || globalThis;
  const root = doc.createElement('div');
  root.className = 'vc';
  root.setAttribute('aria-hidden', 'true');
  // Touch drags stay the cube's (no pan or pinch of the page in the box).
  root.style.touchAction = 'none';
  root.innerHTML = `<div class="vc-box"><div class="vc-shadow"></div><div class="vc-fade"><div class="vc-cube"></div></div><svg class="vc-triad" viewBox="0 0 ${SLOT_UNITS} ${SLOT_UNITS}" aria-hidden="true"></svg><svg class="vc-arrows" viewBox="0 0 ${CUBE_BOX} ${CUBE_BOX}" aria-hidden="true"></svg></div>`;
  host.replaceChildren(root);
  const box = root.querySelector('.vc-box');
  const shadow = root.querySelector('.vc-shadow');
  const cube = root.querySelector('.vc-cube');
  const fade = root.querySelector('.vc-fade');
  const triad = root.querySelector('.vc-triad');
  const arrows = root.querySelector('.vc-arrows');
  const state = {frame: orientationFrame(null), arrows: true, axes: true, box: BOX_PX, quaternion: null, pieces: []};
  let tones = new Map();
  const ready = () => Boolean(camera?.ready?.());
  // The camera's start ends other live input (main.js endLiveDrags), which must not end the drag or hold starting it.
  let starting = false;
  const startCamera = () => { starting = true; try { return camera.start?.() !== false; } finally { starting = false; } };

  // ---------- the pieces' press sink and the nearest view ----------
  const sink = (piece, on) => {
    if (!piece?.base) return;
    piece.el.style.transform = on ? `${piece.base} translateZ(-1px)` : piece.base;
    piece.el.classList.toggle('is-sunk', on);
  };
  const unsinkAll = () => { for (const piece of state.pieces) if (piece.el.classList.contains('is-sunk')) sink(piece, false); };
  let nearOn = false, nearTimer = 0, nearEl = null;
  function highlightNearest() {
    let best = null;
    if (nearOn && state.quaternion) {
      const b = viewRows(state.quaternion)[2]; // the direction to the camera, in model space
      let bd = -2;
      for (const piece of state.pieces) { const d = dot(norm(piece.dir), b); if (d > bd) { bd = d; best = piece; } }
      if (bd >= 0.9999) best = null; // looking straight at it: nothing to point at
    }
    const el = best?.el || null;
    if (el === nearEl) return;
    nearEl?.classList.remove('is-near');
    el?.classList.add('is-near');
    nearEl = el;
  }
  function showNearest() {
    nearOn = true;
    timers.clearTimeout(nearTimer);
    nearTimer = timers.setTimeout(() => { nearOn = false; highlightNearest(); }, NEAR_MS);
    highlightNearest();
  }

  // ---------- moves ----------
  // Reduced motion: the camera jumps; the cube alone fades in over 120 ms so the change still reads. The fade runs on the
  // plain wrapper round .vc-cube (the box's full size): opacity below 1 on the preserve-3d cube itself flattens it, and the
  // cube vanished for the fade (checkpoint 2, defect 1).
  function fadeIfReduced() {
    if (camera?.motion?.() === 'reduced') fade.animate?.([{opacity: 0.35}, {opacity: 1}], {duration: FADE_MS, easing: 'ease-out'});
  }
  // The cube's own pending target: clicks during the cube's glide add onto where it is going (FreeCAD), so none is lost.
  let pending = null;
  const base = () => (pending && camera.gliding?.() ? pending : camera.quaternion());
  function turnBy(arrow, degrees) {
    if (!ready()) return false;
    const from = base();
    if (!quaternion4(from)) return false;
    const next = arrowTurn(from, arrow, degrees);
    if (!next) return false;
    fadeIfReduced();
    camera.turnTo(next, {glide: true});
    pending = next;
    showNearest();
    return true;
  }
  function pick(piece) {
    if (!ready() || !piece?.view) return false;
    // Every click fits the model; the face already shown fits without turning, a tilted one squares up (viewFor puts the
    // exact view, so a click on the view shown turns nothing). No message for either.
    fadeIfReduced();
    const result = camera.pick(piece.view);
    const pose = viewFor(piece.view, state.frame);
    pending = pose ? [...pose.quaternion] : null;
    return result;
  }

  // ---------- presses in the box ----------
  let drag = null; // {id, x0, y0, start, moved, piece}
  let swallowClick = false; // the click after a drag, a long-press or a Mac Ctrl+click
  let busy = false; // a drag or a hold is moving the camera
  let rightDown = null; // a right press in the box: Cube Settings on its release (G5)
  let longPress = null; // a touch or pen press in the box: {id, x, y, timer, fired}
  let macCtrl = null; // a Mac Ctrl+left press in the box: its click is the menu's
  // G5b: the element focused when the last press in the box began (Cube Settings gives focus back to it), and where a mouse
  // or pen pointer rests over the box (null once it leaves; a touch never rests).
  let focusAtPress = null;
  let resting = null;
  const swallowSoon = () => { swallowClick = true; timers.setTimeout(() => { swallowClick = false; }, 0); };
  // The drag area: the cube's slot (the mockup's 90-unit slot, 51 to 249 in the box's 300 units) and the pieces. Outside
  // it, the empty ring round the cube does nothing.
  function inSlot(event) {
    const r = box.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return false;
    const x = (event.clientX - r.left) / r.width * CUBE_BOX, y = (event.clientY - r.top) / r.height * CUBE_BOX;
    const lo = (CUBE_BOX - SLOT_UNITS * SLOT) / 2, hi = CUBE_BOX - lo;
    return x >= lo && x <= hi && y >= lo && y <= hi;
  }
  const pieceOf = target => { const el = target?.closest?.('.vc-piece'); return el ? state.pieces.find(piece => piece.el === el) || null : null; };
  const isMacNow = () => Boolean(typeof isMac === 'function' ? isMac() : isMac);

  function endLongPress() { if (longPress) { timers.clearTimeout(longPress.timer); longPress = null; } }
  // Checkpoint 4 fix 2: the long-press's own release never acts on what opened under the finger (the sheet's Size slider,
  // a row of Cube Settings). From the moment it fires until just after its release, the browser's mouse events and click
  // for it are swallowed wherever they land; a new press ends that at once.
  let releaseGuard = null; // {id, timer}
  function endReleaseGuard() { if (releaseGuard) { timers.clearTimeout(releaseGuard.timer); releaseGuard = null; } }
  function releaseGuardEnds(id) {
    if (!releaseGuard || releaseGuard.id !== id) return;
    timers.clearTimeout(releaseGuard.timer);
    releaseGuard.timer = timers.setTimeout(endReleaseGuard, RELEASE_GUARD_MS);
  }
  for (const type of RELEASE_GUARDED) {
    win.addEventListener(type, event => {
      if (!releaseGuard) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
  }
  win.addEventListener('pointerdown', endReleaseGuard, true);
  // Two fingers in the box (checkpoint 2, defect 3): a pinch there does nothing. A second touch pressed in the box cancels a
  // drag (the camera goes back to where it started), a hold, an arrow press and a long press, and nothing turns until every
  // touch is up. Seen in the capture phase, before the arrows' and the pieces' own handlers.
  const touches = new Set(); // the touch pointers pressed in the box and still down
  let pinched = false;
  function cancelForPinch() {
    endLongPress();
    clearArrowPress();
    endHold();
    const was = drag;
    if (was?.moved && quaternion4(was.start)) camera.turnTo(was.start, {glide: false});
    endDrag();
  }
  root.addEventListener('pointerdown', event => {
    focusAtPress = doc.activeElement || null;
    if (event.pointerType !== 'touch') return;
    touches.add(event.pointerId);
    if (touches.size < 2 && !pinched) return;
    pinched = true;
    cancelForPinch();
    event.stopPropagation();
  }, true);
  const touchUp = event => {
    if (!touches.delete(event.pointerId) || touches.size || !pinched) return;
    pinched = false;
    swallowSoon();
  };
  root.addEventListener('pointerdown', event => {
    if (event.pointerType === 'touch' || event.pointerType === 'pen') {
      endLongPress();
      const press = {id: event.pointerId, x: event.clientX, y: event.clientY, fired: false, timer: 0};
      press.timer = timers.setTimeout(() => {
        press.fired = true;
        unsinkAll();
        swallowClick = true;
        endReleaseGuard();
        releaseGuard = {id: press.id, timer: 0};
        endDrag();
        onMenu({x: press.x, y: press.y, how: 'long-press', focus: focusAtPress});
      }, LONG_PRESS_MS);
      longPress = press;
    }
    if (secondaryPress(event, isMacNow())) {
      // A right press never turns (a right-drag included); a Mac Ctrl+click is the menu's (its contextmenu event).
      if (event.button === 2) rightDown = {id: event.pointerId};
      else macCtrl = {id: event.pointerId};
      return;
    }
    if (arrowOf(event.target)) return; // the arrows' own (below)
    if (event.button !== 0 || !ready()) return;
    const piece = pieceOf(event.target);
    if (!piece && !inSlot(event)) return; // the empty ring
    if (piece) sink(piece, true);
    drag = {id: event.pointerId, x0: event.clientX, y0: event.clientY, start: null, moved: false, piece};
  });
  root.addEventListener('pointermove', event => {
    if (longPress && event.pointerId === longPress.id && Math.hypot(event.clientX - longPress.x, event.clientY - longPress.y) > LONG_PRESS_MOVE_PX) endLongPress();
    if (!drag || event.pointerId !== drag.id) return;
    if (event.buttons === 0) { endDrag(); return; }
    const DX = event.clientX - drag.x0, DY = event.clientY - drag.y0;
    if (!drag.moved) {
      if (Math.hypot(DX, DY) < DRAG_PX) return;
      unsinkAll();
      // Captured only once it is a drag, so a plain click reaches the piece.
      try { root.setPointerCapture?.(drag.id); } catch { /* the pointer is gone */ }
      if (!startCamera()) { drag = null; return; }
      drag.moved = true;
      busy = true;
      pending = null;
      drag.start = camera.quaternion();
      // The Rotate style the viewer runs now, taken for the whole drag (a Settings change applies from the next drag).
      drag.style = camera.style?.() === 'orbit' ? 'orbit' : 'trackball';
    }
    if (!quaternion4(drag.start)) return;
    const next = (drag.style === 'orbit' ? orbitTurn : dragTurn)(drag.start, DX, DY, {up: state.frame.U});
    camera.turnTo(next, {glide: false});
    showNearest();
  });
  // The drag stops on release (the picked "stop"), wherever it is: in the box or outside the window, a cancel, the window's
  // blur, its own lost capture, or a move with no button down (the "sticky" bug: a missed release kept turning).
  // A release that never became a drag is the pressed piece's click (`pick`): it picks the piece pressed, not the one hit
  // at the release (the sunk piece's hit test can miss it), and the browser's click that follows is swallowed.
  function endDrag({pick: picks = false} = {}) {
    const was = drag;
    drag = null;
    unsinkAll();
    if (!was) return;
    if (!was.moved) {
      if (picks && was.piece) { swallowSoon(); pick(was.piece); }
      return;
    }
    swallowSoon();
    busy = false;
    camera.end?.();
  }
  win.addEventListener('pointerup', event => {
    const longFired = Boolean(longPress && event.pointerId === longPress.id && longPress.fired);
    if (longPress && event.pointerId === longPress.id) endLongPress();
    if (longFired) swallowSoon();
    releaseGuardEnds(event.pointerId);
    if (rightDown && event.button === 2) { rightDown = null; onMenu({x: event.clientX, y: event.clientY, how: 'right-click', focus: focusAtPress}); }
    if (macCtrl && event.pointerId === macCtrl.id) { macCtrl = null; swallowSoon(); }
    if (drag && event.pointerId === drag.id) endDrag({pick: !longFired && event.button === 0});
    unsinkAll();
    touchUp(event);
  }, true);
  win.addEventListener('pointercancel', event => {
    if (longPress && event.pointerId === longPress.id) { if (longPress.fired) swallowClick = false; endLongPress(); }
    releaseGuardEnds(event.pointerId);
    if (rightDown && event.pointerId === rightDown.id) rightDown = null;
    if (macCtrl && event.pointerId === macCtrl.id) macCtrl = null;
    if (drag && event.pointerId === drag.id) endDrag();
    touchUp(event);
  }, true);
  win.addEventListener('blur', () => { touches.clear(); if (pinched) { pinched = false; swallowClick = false; } if (longPress?.fired) swallowClick = false; endLongPress(); endReleaseGuard(); rightDown = null; macCtrl = null; endDrag(); endHold(); clearArrowPress(); });
  root.addEventListener('lostpointercapture', event => { if (event.target === root && drag?.moved) endDrag(); });
  // The browser's menu never shows in the box; a Mac Ctrl+click (its contextmenu event without a right press) is the menu's.
  root.addEventListener('contextmenu', event => {
    event.preventDefault();
    if (!rightDown && !longPress?.fired && event.button !== 2 && macCtrl) onMenu({x: event.clientX, y: event.clientY, how: 'ctrl-click', focus: focusAtPress});
  });
  // G5b: where a mouse or pen pointer rests over the box, for the menu key (Cube Settings at the pointer).
  const rest = event => { resting = event.pointerType === 'touch' ? null : {x: event.clientX, y: event.clientY}; };
  root.addEventListener('pointerenter', rest);
  root.addEventListener('pointermove', rest);
  root.addEventListener('pointerleave', () => { resting = null; });
  win.addEventListener('blur', () => { resting = null; });
  // The wheel and a pinch do nothing in the box (no zoom, no page scroll).
  root.addEventListener('wheel', event => { event.preventDefault(); }, {passive: false});
  root.addEventListener('click', event => {
    if (swallowClick || pinched || drag?.moved) { event.stopPropagation(); event.preventDefault(); }
  }, true);

  // ---------- the arrows ----------
  // A press turns 15 deg (Shift at the press: a chevron 90 deg) on release; held past 300 ms it turns smoothly at 60 deg/s
  // until released, and the release adds nothing. Left button only. On touch or pen an arrow never starts a hold turn, and
  // a press of 500 ms or more (the long-press for Cube Settings) turns nothing. One press at a time, on the arrows' layer.
  let hold = null; // the running hold: {g, raf, last}
  let arrowPress = null; // {g, id, shift, at, touchy, timer}
  function endHold() {
    if (!hold) return false;
    timers.cancelAnimationFrame(hold.raf);
    hold.g.classList.remove('is-press');
    hold = null;
    busy = false;
    camera?.end?.();
    return true;
  }
  function clearArrowPress() {
    if (!arrowPress) return;
    timers.clearTimeout(arrowPress.timer);
    if (hold?.g !== arrowPress.g) arrowPress.g.classList.remove('is-press');
    arrowPress = null;
  }
  const arrowOf = target => target?.closest?.('[data-arrow]') || null;
  function startHold(g) {
    if (!startCamera()) return;
    pending = null;
    busy = true;
    const a = ARROWS[g.dataset.arrow];
    const running = {g, raf: 0, last: now()};
    hold = running;
    const tick = () => {
      if (hold !== running) return;
      const t = now(), dt = Math.max(0, (t - running.last) / 1000);
      running.last = t;
      const from = camera.quaternion();
      if (quaternion4(from) && dt > 0) { camera.turnTo(turnedView(from, a.axis, a.sign * dt * HOLD_SPEED), {glide: false}); showNearest(); }
      running.raf = timers.requestAnimationFrame(tick);
    };
    running.raf = timers.requestAnimationFrame(tick);
  }
  arrows.addEventListener('pointerdown', event => {
    const g = arrowOf(event.target);
    if (!g || event.button !== 0 || secondaryPress(event, isMacNow())) return;
    event.preventDefault();
    endHold();
    clearArrowPress();
    const touchy = event.pointerType === 'touch' || event.pointerType === 'pen';
    const press = {g, id: event.pointerId, shift: Boolean(event.shiftKey), at: now(), touchy, timer: 0};
    arrowPress = press;
    g.classList.add('is-press');
    if (touchy || !ready()) return;
    press.timer = timers.setTimeout(() => {
      if (arrowPress !== press) return;
      arrowPress = null;
      startHold(g);
    }, HOLD_MS);
  });
  arrows.addEventListener('pointerup', event => {
    const g = arrowOf(event.target);
    if (!g || event.button !== 0) return;
    if (hold?.g === g) { endHold(); return; }
    const press = arrowPress;
    if (!press || press.g !== g || press.id !== event.pointerId) return;
    clearArrowPress();
    if (press.touchy && now() - press.at >= LONG_PRESS_MS) return;
    const chevron = !['l', 'r'].includes(g.dataset.arrow);
    turnBy(g.dataset.arrow, chevron && press.shift ? SHIFT_DEG : STEP_DEG);
  });
  // A release elsewhere, a cancel or leaving the arrow ends a hold and turns nothing. A release on the arrow itself is
  // left to its pointerup (resetting the hold here made that add a 15 deg click after every hold, tester 19 Oct).
  win.addEventListener('pointerup', event => {
    const g = hold?.g || arrowPress?.g;
    if (!g || g.contains(event.target)) return;
    endHold();
    clearArrowPress();
  }, true);
  win.addEventListener('pointercancel', () => { endHold(); clearArrowPress(); }, true);
  arrows.addEventListener('pointerout', event => {
    const g = arrowOf(event.target);
    if (!g || g.contains(event.relatedTarget)) return;
    if (hold?.g === g) endHold();
    if (arrowPress?.g === g) timers.clearTimeout(arrowPress.timer);
  });

  function build() {
    state.pieces = buildCube(doc, cube, cubePieces(state.frame));
    tones = new Map();
    nearEl = null;
    for (const piece of state.pieces) {
      piece.base = piece.el.style.transform;
      piece.el.addEventListener('pointerleave', () => sink(piece, false));
      piece.el.addEventListener('click', () => { if (!swallowClick) pick(piece); });
    }
    if (state.quaternion) render(state.quaternion);
  }
  // `turning`: the camera's rotation is being turned by a person's input (an orbit drag, a touch turn, the arrow keys), so
  // the piece nearest the view tints; the cube's own drags, holds and arrow turns tint it themselves.
  function render(quaternion, {turning = false} = {}) {
    if (!quaternion4(quaternion)) return;
    const turned = turning && state.quaternion && turnAngle(state.quaternion, quaternion) > 1e-9;
    state.quaternion = [...quaternion];
    const matrix = cubeMatrix(quaternion), rows = viewRows(quaternion);
    cube.style.transform = `matrix3d(${matrix.map(value => n3(value)).join(',')})`;
    triad.innerHTML = state.axes ? triadSvg(matrix) : '';
    for (const piece of state.pieces) {
      const tone = pieceTone(rows, piece.dir).toFixed(3);
      if (tones.get(piece.el) !== tone) { tones.set(piece.el, tone); piece.el.style.setProperty('--x-tone', tone); }
    }
    // Seen from above (along Up) the shadow lies under the cube; from the side it flattens and fades.
    const up = Math.abs(dot(rows[2], state.frame.U));
    shadow.style.opacity = (0.55 + 0.45 * (1 - up)).toFixed(3);
    shadow.style.transform = `scale(${(1 + 0.12 * (1 - up)).toFixed(3)}, ${(0.8 + 0.4 * up).toFixed(3)})`;
    if (turned) showNearest();
    else highlightNearest();
  }
  function drawArrows() {
    endHold();
    clearArrowPress();
    arrows.innerHTML = state.arrows ? arrowsSvg() : '';
  }
  function setBox(px) {
    const next = Number(px);
    if (!(next > 0)) return;
    state.box = next;
    box.style.transform = `scale(${n3(next / CUBE_BOX)})`;
  }

  build();
  drawArrows();
  setBox(state.box);
  return {
    element: root,
    render,
    // A new Up or Front names the faces again (the pieces keep their model directions).
    setFrame(value) {
      const next = orientationFrame(value);
      if (next.up === state.frame.up && next.front === state.frame.front) return false;
      state.frame = next;
      pending = null;
      build();
      return true;
    },
    // Navigation arrows and X, Y, Z arrows (the person's cubeArrows and cubeAxes).
    set({arrows: showArrows = state.arrows, axes = state.axes} = {}) {
      const arrowsChanged = Boolean(showArrows) !== state.arrows;
      state.arrows = Boolean(showArrows);
      state.axes = Boolean(axes);
      if (arrowsChanged) drawArrows();
      if (state.quaternion) render(state.quaternion);
    },
    setBox,
    // The viewer's theme ('light' or 'dark'; the shadow's dark take) and the phone layout (no navigation arrows).
    setTheme(theme) { root.classList.toggle('is-dark', theme === 'dark'); },
    setPhone(phone) { root.classList.toggle('is-phone', Boolean(phone)); },
    // A drag or a hold is turning the camera (the camera is not at rest).
    get busy() { return busy; },
    // G5b: where the pointer rests over the box ({x, y}, client px), or null: the menu key opens Cube Settings there only.
    menuKeyPoint: () => (resting && root.isConnected ? {...resting} : null),
    // Another camera move or Escape takes over: a drag or a hold ends where the camera is; the cube's pending target goes.
    endInput() { if (starting) return; pending = null; endDrag(); endHold(); clearArrowPress(); },
    // For checks: the box, the switches, the frame and each piece's kind, direction, view and label; the nearest view lit.
    state: () => ({box: state.box, arrows: state.arrows, axes: state.axes, up: state.frame.up, front: state.frame.front, busy,
      near: nearEl?.dataset?.view || null,
      pieces: state.pieces.map(({kind, dir, view, label}) => ({kind, dir: [...dir], view, ...(label ? {label} : {})}))}),
  };
}
