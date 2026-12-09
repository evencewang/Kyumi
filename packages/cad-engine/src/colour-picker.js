// Card UX4: Pick B, the lab's own colour picker (DECISIONS "UI pass 2", group 5: a shade square over a hue bar inside the
// Display menu's Custom panel, lab styling, the same on every system; it replaces the browser's colour input). Pure
// helpers: the hex, RGB and HSV conversions, the hex field's reading, where a pointer or a key puts the colour, and the
// one-per-frame throttle the model recolouring runs through during a drag. row.js draws the picker; main.js recolours.
//
// Colours are '#RRGGBB' in upper case; RGB channels 0 to 255; HSV as [hue 0 to 360, saturation 0 to 1, value 0 to 1].

const HEX = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;

// The hex field's text as a colour: six hex digits, or three that expand (#FFF is #FFFFFF, as colour pickers do), with or
// without '#', spaces around ignored; else null (the field shows its red ring and nothing changes).
export function clampHex(text) {
  const match = HEX.exec(String(text ?? '').trim());
  if (!match) return null;
  const digits = match[1].length === 3 ? [...match[1]].map(digit => digit + digit).join('') : match[1];
  return `#${digits.toUpperCase()}`;
}

// The hex field while typing (UX4 stack-top review, Minor 7): only six digits apply live, so typing #2F7FB8 never
// flashes #22FF77 on its way; three digits apply when the field commits (Enter, leaving it: clampHex). `bad` is true
// only for text that could never be a colour, so a short hex on its way is not ringed red.
export function liveHex(text) {
  const clean = String(text ?? '').trim();
  const match = HEX.exec(clean);
  if (match && match[1].length === 6) return {hex: clampHex(clean), bad: false};
  return {hex: null, bad: !/^#?[0-9a-f]{0,6}$/i.test(clean)};
}

export function hexToRgb(hex) {
  const clean = clampHex(hex);
  if (!clean) return null;
  return [1, 3, 5].map(at => parseInt(clean.slice(at, at + 2), 16));
}

const channel = value => Math.max(0, Math.min(255, Math.round(Number(value) || 0)));
export function rgbToHex(rgb) {
  return `#${(rgb || []).slice(0, 3).map(value => channel(value).toString(16).padStart(2, '0')).join('').toUpperCase()}`;
}

export function rgbToHsv([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), delta = max - min;
  let hue = 0;
  if (delta) {
    hue = max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
    hue *= 60;
    if (hue < 0) hue += 360;
  }
  return [hue, max ? delta / max : 0, max];
}

export function hsvToRgb([hue, saturation, value]) {
  const h = ((Number(hue) % 360) + 360) % 360;
  const s = clamp01(saturation), v = clamp01(value);
  const c = v * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = v - c;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}

export const hsvToHex = hsv => rgbToHex(hsvToRgb(hsv));
export const hexToHsv = hex => { const rgb = hexToRgb(hex); return rgb ? rgbToHsv(rgb) : null; };

function clamp01(value) { return Math.max(0, Math.min(1, Number(value) || 0)); }
// The hue bar stops just short of 360 so its right end stays red without wrapping the knob to the left.
export const HUE_MAX = 359.9;

// The HSV a colour's hex gives, keeping the hue (and saturation) the picker already has when the hex says nothing about
// them: a grey has no hue, black no saturation either. So a drag into the square's black corner does not throw the hue
// bar back to red.
export function hsvForHex(hex, previous = null) {
  const next = hexToHsv(hex);
  if (!next) return previous;
  if (previous && hsvToHex(previous) === clampHex(hex)) return previous;
  const [hue, saturation, value] = next;
  if (!previous) return next;
  if (value === 0) return [previous[0], previous[1], 0];
  if (saturation === 0) return [previous[0], 0, value];
  return [hue, saturation, value];
}

// A point in the shade square (fractions of its width and height from its top-left) as saturation and value.
export function svFromPoint(hsv, x, y) {
  return [hsv[0], clamp01(x), 1 - clamp01(y)];
}
// A point along the hue bar (a fraction of its width) as the hue.
export function hueFromPoint(hsv, x) {
  return [Math.min(HUE_MAX, clamp01(x) * 360), hsv[1], hsv[2]];
}
// Where the dot and the knob sit, as percentages: the dot at (saturation, 1 - value), the knob at hue / 360.
export function pickerPlaces(hsv) {
  return {dotLeft: hsv[1] * 100, dotTop: (1 - hsv[2]) * 100, knobLeft: (hsv[0] / 360) * 100};
}

// The keyboard on the square and the bar: arrows move by 1%, Shift+arrows by 10%. On the square left and right change
// saturation, up and down value; on the bar every arrow moves the hue. Null for any other key.
export function stepHsv(hsv, part, key, shift = false) {
  const by = shift ? 0.1 : 0.01;
  const sign = key === 'ArrowRight' || key === 'ArrowUp' ? 1 : key === 'ArrowLeft' || key === 'ArrowDown' ? -1 : 0;
  if (!sign) return null;
  if (part === 'hue') return [Math.max(0, Math.min(HUE_MAX, hsv[0] + sign * by * 360)), hsv[1], hsv[2]];
  if (key === 'ArrowLeft' || key === 'ArrowRight') return [hsv[0], clamp01(hsv[1] + sign * by), hsv[2]];
  return [hsv[0], hsv[1], clamp01(hsv[2] + sign * by)];
}

// At most one call per animation frame, with the latest value: `schedule(fn)` queues `run` for the next frame (a
// requestAnimationFrame). flush() runs a waiting call now (a drag's release); cancel() drops it.
export function createFrameThrottle(run, schedule = callback => globalThis.requestAnimationFrame(callback), unschedule = id => globalThis.cancelAnimationFrame?.(id)) {
  let pending = false;
  let latest;
  let id = null;
  const fire = () => {
    id = null;
    if (!pending) return;
    pending = false;
    run(latest);
  };
  return {
    push(value) {
      latest = value;
      pending = true;
      if (id === null) id = schedule(fire);
    },
    flush() {
      if (id !== null) { unschedule(id); id = null; }
      fire();
    },
    cancel() {
      if (id !== null) { unschedule(id); id = null; }
      pending = false;
    },
    get pending() { return pending; },
  };
}
