// Card NV1b: the input device (Auto, Mouse, Trackpad), the one trackpad map every preset shares, and touch.
//
// DECISIONS "Navigation additions" 2 and 6, "Mouse presets and single-part Auto" follow-up 6 (one trackpad map in every
// preset), "NV1 and AS1 reviews settled" (no hands-on gate: verified from the browsers' own source and open-source wheel
// handling; fail safe: when unclear, Auto treats the wheel as a mouse). The fixtures under tests/fixtures/input-device/
// cite where every value comes from.
//
// The facts the classifier stands on (each fixture repeats its source):
// - Chromium on macOS (components/input/web_input_event_builders_mac.mm): a continuous (trackpad, Magic Mouse) event
//   has integer point deltas and wheel_ticks = delta / kScrollbarPixelsPerCocoaTick (40); a notched wheel has
//   delta = [NSEvent deltaY] * 40 and wheel_ticks = the integer line count. Blink (wheel_event.cc) gives
//   wheelDelta = wheel_ticks * 120 and deltaY = -delta, both over devicePixelRatio. So a Chrome trackpad has
//   wheelDeltaY === -3 * deltaY and a Chrome notched wheel does not (4.000244140625 against 120).
// - WebKit (WebEventFactory.mm, WheelEvent.cpp): wheelTicks = delta / 40 for continuous events and ticks = [NSEvent
//   deltaY] for a notched wheel, whose delta is that times 40: wheelDelta is -3 * deltaY for both. In Safari the ratio
//   is no evidence.
// - A macOS notched wheel's delta is a multiple of 4.000244140625 in Chrome and Safari (maplibre-gl scroll_zoom.ts
//   wheelZoomDelta, the test it uses for a wheel). Line and page mode are wheels (maplibre; Firefox's mouse wheel).
// - A trackpad pinch arrives as a wheel with ctrlKey and deltaY = -100 * ln(scale) (Chromium touchpad_pinch_event_queue.cc
//   CreateSyntheticWheelFromTouchpadPinchEvent); Safari sends gesturestart / gesturechange (and, from Safari 15, the
//   same ctrl wheels).
// - Pixel mode alone is no evidence (Chrome and Safari report pixel mode for mouse wheels on macOS; a Magic Mouse sends
//   continuous deltas like a trackpad). Shift + wheel and a wheel with the Control key held are no evidence.

export const INPUT_DEVICES = Object.freeze(['auto', 'mouse', 'trackpad']);
export const DEFAULT_INPUT_DEVICE = 'auto';
export const normalizeInputDevice = value => (INPUT_DEVICES.includes(value) ? value : DEFAULT_INPUT_DEVICE);

// The named thresholds (the report lists them with their fixtures).
// Chromium ui::kScrollbarPixelsPerCocoaTick and WebCore Scrollbar::pixelsPerLineStep(): px per Cocoa line.
export const COCOA_PX_PER_TICK = 40;
// Blink and WebKit kTickMultiplier / TickMultiplier: wheelDelta per tick.
export const TICK_MULTIPLIER = 120;
// maplibre-gl scroll_zoom.ts wheelZoomDelta: a macOS notched wheel's delta step (40 * 0.100006103515625).
export const MAC_NOTCH_PX = 4.000244140625;
// maplibre-gl scroll_zoom.ts: a stream with a gap over 400 ms starts a new gesture (it resets its wheel / trackpad type).
export const GESTURE_GAP_MS = 400;
// Chromium CreateSyntheticWheelFromTouchpadPinchEvent: delta_y = 100 * ln(scale).
export const PINCH_PX_PER_E = 100;
// The largest ctrlKey wheel step read as a pinch (NV1b stack-top review, Major 1). A pinch step is -100 ln(scale) per
// event, a few px (the CDP and published recordings stay under 6; a scale of 1.6 in one event is 47). A mouse's Ctrl +
// wheel whose Control keydown the page missed is a notch: 100 px on Windows, 53 or 120 elsewhere; read as a pinch it
// zoomed 2.7 times per notch.
export const PINCH_MAX_PX = 50;
// The line and page sizes a line or page mode wheel scrolls (the lab's wheel counts a line as 16 px, as the orbit
// controls do; a page as the canvas height).
export const LINE_PX = 16;

const near = (a, b, eps) => Math.abs(a - b) <= eps;
const num = value => (Number.isFinite(Number(value)) ? Number(value) : 0);

// The browser engine, for the one rule that is Chrome's only (the -3 ratio). 'blink', 'webkit', 'gecko' or 'other'.
export function detectEngine({userAgent = '', brands = null, hasGestureEvent = false} = {}) {
  if (Array.isArray(brands) && brands.some(brand => /Chromium|Google Chrome|Microsoft Edge/.test(brand?.brand || ''))) return 'blink';
  // Chrome on iOS (CriOS) is WebKit, as every iOS browser is (NV1b stack-top review, Minor 10).
  if (/CriOS\/|FxiOS\/|EdgiOS\//.test(userAgent)) return 'webkit';
  if (/Chrome\/|Chromium\/|Edg\//.test(userAgent)) return 'blink';
  if (/Firefox\//.test(userAgent)) return 'gecko';
  if (hasGestureEvent || /AppleWebKit\//.test(userAgent)) return 'webkit';
  return 'other';
}

// Is this delta a macOS notched wheel's (a whole multiple of MAC_NOTCH_PX, maplibre's test)? Zero is not.
export function macNotch(delta) {
  const value = Math.abs(num(delta));
  if (!(value > 0)) return false;
  const steps = value / MAC_NOTCH_PX;
  return Math.round(steps) >= 1 && near(steps, Math.round(steps), 1e-6);
}

// Is this ctrlKey wheel shaped like a pinch step: pixel mode, a small vertical step, not a macOS notch?
export function pinchShaped(event) {
  if (!event?.ctrlKey || num(event.deltaMode) !== 0) return false;
  const dy = Math.abs(num(event.deltaY));
  return dy > 0 && dy < PINCH_MAX_PX && !macNotch(dy);
}

// The evidence one wheel event gives: 'trackpad', 'mouse' or null (none), with the rule that decided it.
// `event`: {deltaX, deltaY, deltaMode, wheelDeltaX, wheelDeltaY, ctrlKey, shiftKey}; `engine` as detectEngine gives;
// `controlHeld`: a Control keydown came before this wheel and no keyup since; `dpr`: window.devicePixelRatio.
export function wheelEvidence(event, {engine = 'other', controlHeld = false, dpr = 1} = {}) {
  if (!event) return {device: null, rule: 'none'};
  // Shift + wheel (the browser may turn it sideways) and a wheel with Control held are no evidence either way.
  if (event.shiftKey) return {device: null, rule: 'shift'};
  if (event.ctrlKey && controlHeld) return {device: null, rule: 'control-held'};
  const mode = num(event.deltaMode);
  const dx = num(event.deltaX), dy = num(event.deltaY);
  const vertical = Math.abs(dy) >= Math.abs(dx);
  const delta = vertical ? dy : dx;
  const wheelDelta = vertical ? event.wheelDeltaY : event.wheelDeltaX;
  // Line and page mode are wheels (Firefox's mouse wheel; maplibre treats DOM_DELTA_LINE as a wheel).
  if (mode === 1 || mode === 2) return {device: 'mouse', rule: 'line-mode'};
  // A macOS notched wheel's step (maplibre wheelZoomDelta), in Chrome and Safari; a pinch never lands on it.
  if (macNotch(delta)) return {device: 'mouse', rule: 'mac-notch'};
  // A ctrlKey wheel with no Control key held, shaped like a pinch step, is a pinch: a trackpad. A larger one may be a
  // mouse's Ctrl + wheel whose keydown the page missed (NV1b stack-top review, Major 1), or one very large pinch step: it
  // zooms as a wheel (main.js) and is no evidence (below).
  if (event.ctrlKey && pinchShaped(event)) return {device: 'trackpad', rule: 'pinch'};
  // Review W15 Minor 14 (card NV2): a ctrlKey wheel with no Control held, in pixel mode and off the macOS notch, that fails
  // pinchShaped only on its size (one very large pinch step) is no evidence either way: it never reaches the tick rule,
  // which would read it as a mouse.
  if (event.ctrlKey && mode === 0 && Math.abs(dy) >= PINCH_MAX_PX && !macNotch(dy)) return {device: null, rule: 'ctrl-large'};
  if (!delta) return {device: null, rule: 'zero'};
  if (engine === 'blink' && Number.isFinite(Number(wheelDelta)) && Number(wheelDelta) !== 0) {
    const wd = Number(wheelDelta);
    // Chrome's continuous events: wheelDelta = -3 * delta (truncated to a whole number, so within 1). A delta that is a
    // whole multiple of 40 is left out: a notched wheel whose NSEvent delta is a whole line gives the same ratio.
    // Blink divides wheelDelta by devicePixelRatio (wheel_event.cc); whether the delta is divided the same way on a
    // high-density screen is settled by the CDP recording, so the ratio is read both ways (-3, and -3 / dpr). A macOS
    // notch is caught above; the -3 / dpr reading is refused for a whole tick (120, or 120 / dpr), which a Windows notch
    // (100 px, 120) at 250 % would otherwise match.
    const ratioAt = scale => near(wd, -3 * delta * scale, 1);
    const wholeTick = size => near(Math.abs(wd) / size, Math.round(Math.abs(wd) / size), 1e-3);
    const ratio = ratioAt(1) ? 'blink-ratio'
      : dpr > 0 && dpr !== 1 && ratioAt(1 / dpr) && !wholeTick(TICK_MULTIPLIER) && !wholeTick(TICK_MULTIPLIER / dpr) ? 'blink-ratio-dpr' : null;
    // The ratio alone no longer decides a trackpad (DECISIONS "NV1b Auto and smooth-scrolling mice", 27 Sep): a
    // smooth-scrolling mouse (Logitech Options+, Mos, a Magic Mouse) takes the same continuous path. It stays a
    // continuous stream (no evidence) until a pinch, a Safari gesture or a two-axis scroll confirms a trackpad.
    if (ratio) {
      const wholeLines = near(delta / COCOA_PX_PER_TICK, Math.round(delta / COCOA_PX_PER_TICK), 1e-9);
      return {device: null, rule: wholeLines ? `${ratio}-whole-line` : ratio};
    }
    // Chrome's notched wheels: whole ticks of 120 (over devicePixelRatio) with any other ratio (Windows 100 px or Linux
    // per notch; macOS 4.000244140625 per NSEvent step).
    // Both readings again: whole ticks of 120 / dpr, or of 120 undivided.
    const ticksOf = size => { const ticks = Math.abs(wd) / size; return Math.round(ticks) >= 1 && near(ticks, Math.round(ticks), 1e-3); };
    if (ticksOf(TICK_MULTIPLIER / (dpr > 0 ? dpr : 1)) || ticksOf(TICK_MULTIPLIER)) return {device: 'mouse', rule: 'blink-ticks'};
  }
  // Pixel mode alone is no evidence (a Magic Mouse, Safari's trackpad scroll, Firefox's trackpad scroll).
  return {device: null, rule: 'unclear'};
}

// ---------------------------------------------------------------------------------------------------------------------
// The classifier: Auto's state. `decided` is null until the first clear signal, then 'mouse' or 'trackpad', held until a
// different stream is clearly seen. A wheel stream (gaps under GESTURE_GAP_MS) keeps the device it started with, so the
// wheel never flips from zoom to pan in the middle of a gesture; a decision made during it applies from the next one.
// A trackpad is confirmed by a pinch, a Safari gesture, or a two-axis scroll: a stream whose events without evidence of
// their own moved both across and down (DECISIONS "NV1b Auto and smooth-scrolling mice": a wheel moves one axis).
// Card NV2 (DECISIONS "NV2 review questions" 1, replacing "Before the swap" 3): only a sign a trackpad cannot send decides
// Mouse: a notched wheel click (the notch, tick and line rules above) or a middle-button press (press(), below). A plain
// scroll decides nothing, so a trackpad whose first scroll is vertical keeps the one-finger map, and a smooth-scroll mouse
// keeps it too until its first middle press or notch (the Input row fixes it either way).
// ---------------------------------------------------------------------------------------------------------------------
export function createInputClassifier({engine = 'other'} = {}) {
  let decided = null;
  let rule = null;
  let stream = null;      // {lastAt, device, x, y} the wheel stream in progress; x, y: a continuous event moved that axis
  let safari = null;      // {zoomBy: 'gesture' | 'wheel' | null, scale} a Safari gesture in progress
  let pinchWheelAt = null; // when the last pinch wheel came (Safari 15 may send one before its gesturestart)
  const decide = evidence => {
    if (!evidence?.device) return false;
    const changed = evidence.device !== decided;
    decided = evidence.device;
    rule = evidence.rule;
    return changed;
  };
  const wheelDeviceFor = (preference) => {
    const pref = normalizeInputDevice(preference);
    if (pref !== 'auto') return pref;
    return decided === 'trackpad' ? 'trackpad' : 'mouse';
  };
  // Card NV2: the stream in progress ends (it decides nothing by itself).
  const closeStream = () => { stream = null; };
  return {
    // One wheel event. Returns {device, pinch, ctrlLarge, evidence, newGesture, decided}: `device` is what this event does
    // ('mouse' zooms, 'trackpad' pans), locked for the stream; `pinch` a trackpad pinch (it zooms in every device).
    wheel(event, {at = 0, controlHeld = false, dpr = 1, preference = 'auto'} = {}) {
      let evidence = wheelEvidence(event, {engine, controlHeld, dpr});
      const newGesture = !stream || !(at - stream.lastAt < GESTURE_GAP_MS);
      if (newGesture) { closeStream(); stream = {lastAt: at, device: null, x: false, y: false}; }
      else stream.lastAt = at;
      // A two-axis scroll: continuous events (no evidence of their own, no Shift or Control) that moved both axes.
      if (!evidence.device && (evidence.rule === 'unclear' || evidence.rule.startsWith('blink-ratio'))) {
        if (num(event?.deltaX)) stream.x = true;
        if (num(event?.deltaY)) stream.y = true;
        if (stream.x && stream.y) evidence = {device: 'trackpad', rule: 'two-axis'};
      }
      decide(evidence);
      // The first event of a stream decides at once, so a clear first event is handled as what it is.
      if (newGesture) stream.device = wheelDeviceFor(preference);
      // A pinch: a ctrlKey wheel shaped like a pinch step with no Control key held. It zooms in every device (a pinch is a
      // zoom); a mouse's Ctrl + wheel is never one (NV1b stack-top review, Major 1).
      const pinch = !controlHeld && pinchShaped(event);
      if (pinch) pinchWheelAt = at;
      // Review W15 Minor 14, the Reverse half (card NV2, coordinator ruling, replacing the first reading): a ctrl-large wheel
      // (ctrlKey, no Control held, too big for a pinch step, off the notch) may be one very large pinch step or a mouse's
      // Ctrl + wheel whose keydown was missed. It is no pinch: main.js zooms it by the wheel's own step (under 2x per notch,
      // NV1b stack-top Major 1), and Reverse zoom never flips it (a pinch is never reversed). No evidence, no trackpad sign.
      const ctrlLarge = !pinch && !controlHeld && wheelEvidence(event, {engine, controlHeld, dpr}).rule === 'ctrl-large';
      // Safari 15+ sends a pinch as gesture events and ctrl wheels: the first source in a gesture zooms, the other is counted once.
      let zoomSkip = false;
      if (pinch && safari) { if (safari.zoomBy === 'gesture') zoomSkip = true; else safari.zoomBy = 'wheel'; }
      return {device: stream.device, pinch, ctrlLarge, zoomSkip, evidence, newGesture, decided};
    },
    // Safari's gesture events ('gesturestart', 'gesturechange', 'gestureend'): a trackpad. Returns the zoom factor a
    // gesturechange asks for (1 when a ctrl wheel already zooms this gesture).
    // `at`: the event's time. A pinch wheel just before gesturestart (Safari may send its first ctrl wheel first) already
    // zoomed this pinch: the wheels go on zooming it and the gesture is counted once (NV1b stack-top review, Minor 11).
    gesture(type, {scale = 1, at = null} = {}) {
      decide({device: 'trackpad', rule: 'safari-gesture'});
      if (type === 'gesturestart') {
        const wheelFirst = Number.isFinite(at) && Number.isFinite(pinchWheelAt) && at - pinchWheelAt >= 0 && at - pinchWheelAt < GESTURE_GAP_MS;
        safari = {zoomBy: wheelFirst ? 'wheel' : null, scale: 1};
        return 1;
      }
      if (type === 'gestureend') { safari = null; return 1; }
      if (!safari) safari = {zoomBy: null, scale: 1};
      const next = Number(scale) > 0 ? Number(scale) : safari.scale;
      const factor = next / safari.scale;
      safari.scale = next;
      if (safari.zoomBy === 'wheel') return 1;
      safari.zoomBy = 'gesture';
      return factor;
    },
    // The buttons' map: the trackpad map until Auto decides (a trackpad works from its first gesture; card NV2: a mouse
    // at worst gets the trackpad map until its first middle press or notch).
    rightMap(preference = 'auto') { return rightButtonMap(preference, decided); },
    // Card NV2 (DECISIONS "NV2 review questions" 1): a pointer press. A middle-button press (no trackpad sends one) is
    // mouse evidence; any other press is none. A finger never is. Returns the decision.
    press({button = 0, pointerType = 'mouse'} = {}) {
      if (button === 1 && pointerType !== 'touch') decide({device: 'mouse', rule: 'middle-press'});
      return decided;
    },
    // Card NV2: end the wheel stream in progress when `force` (a press: nobody scrolls through a click) or when it has
    // been quiet GESTURE_GAP_MS at `at`. It decides nothing by itself. Returns the decision.
    settle({at = null, force = false} = {}) {
      if (stream && (force || (Number.isFinite(at) && !(at - stream.lastAt < GESTURE_GAP_MS)))) closeStream();
      return decided;
    },
    wheelDevice: wheelDeviceFor,
    reset() { decided = null; rule = null; stream = null; safari = null; pinchWheelAt = null; },
    get decided() { return decided; },
    get rule() { return rule; },
    get engine() { return engine; },
  };
}

// The buttons' map for a preference and Auto's decision: 'mouse' (the preset) or 'trackpad' (the one map; card NV2: the
// left button too). Undecided is the trackpad map (ruling 5), until a notch or a middle press decides Mouse.
export function rightButtonMap(preference = 'auto', decided = null) {
  const pref = normalizeInputDevice(preference);
  if (pref === 'mouse') return 'mouse';
  if (pref === 'trackpad') return 'trackpad';
  return decided === 'mouse' ? 'mouse' : 'trackpad';
}

// The device the overlay's gesture rows show: the preference, or Auto's decision (a mouse until it decides); touch when
// the last press was a finger.
export function shownDevice(preference = 'auto', decided = null, lastPointer = 'mouse') {
  if (lastPointer === 'touch') return 'touch';
  const pref = normalizeInputDevice(preference);
  if (pref !== 'auto') return pref;
  return decided === 'trackpad' ? 'trackpad' : 'mouse';
}

// A pinch's zoom factor (above 1 zooms in), from Chromium's deltaY = -100 * ln(scale): the model follows the fingers.
// Never reversed (Reverse zoom flips the mouse wheel only). Blink divides the pinch's deltaY and its wheelDelta (one
// tick, 120) by devicePixelRatio alike (recorded through CDP at deviceScaleFactor 2: wheelDeltaY 60 and half the
// deltaY), so in Blink the tick gives the divisor back: 120 / |wheelDeltaY|.
export function pinchZoomFactor(event, {engine = 'other'} = {}) {
  const dy = num(event?.deltaY);
  if (!dy) return 1;
  const mode = num(event?.deltaMode);
  let px = mode === 1 ? dy * LINE_PX : mode === 2 ? dy * 100 : dy;
  const tick = Math.abs(num(event?.wheelDeltaY));
  if (engine === 'blink' && tick > 0 && tick <= TICK_MULTIPLIER) px *= TICK_MULTIPLIER / tick;
  return Math.exp(-px / PINCH_PX_PER_E);
}

// Two-finger scroll pans: the model moves with the fingers (a natural scroll up moves the model up), in CSS px.
export function scrollPanDelta(event, {pageHeight = 800} = {}) {
  const mode = num(event?.deltaMode);
  const unit = mode === 1 ? LINE_PX : mode === 2 ? pageHeight : 1;
  return {dx: -num(event?.deltaX) * unit, dy: -num(event?.deltaY) * unit};
}

// ---------------------------------------------------------------------------------------------------------------------
// Touch (Navigation additions 6; Onshape's touch map, research/mouse-presets.md 1): one finger orbits (about the touch
// point; the pill's Pan hold pans), two fingers pan, pinch zooms, a twist rolls, a tap selects (AS1's click path), a still
// two-finger tap opens the menu and never selects. The same in every preset.
// ---------------------------------------------------------------------------------------------------------------------
// A tap's movement tolerance, larger than the mouse's CLICK_MOVE_PX (4): between Android's touch slop (8 dp,
// ViewConfiguration) and Chromium's max_touch_move_in_pixels_for_click (15 dip, ui/events/gesture_detection).
export const TOUCH_TAP_PX = 10;
// A twist rolls only after the fingers turn this far, so a pinch or a two-finger pan does not tilt the view.
export const TWIST_START_DEG = 8;

const angleOf = (a, b) => Math.atan2(b.y - a.y, b.x - a.x);
const wrap = angle => { let value = angle; while (value > Math.PI) value -= 2 * Math.PI; while (value < -Math.PI) value += 2 * Math.PI; return value; };

// Pure touch tracking. Each call returns what to do:
// - down: {type: 'one', reset} a first finger (`reset`: a new primary touch found fingers whose lift was never seen and
//   dropped them; a drag they started ends), {type: 'two', cancelOne} a second (the first finger's drag ends; no tap
//   now), {type: 'ignore'} a third.
// - move: {type: 'wait'} within the tap tolerance; {type: 'one', begin, dx, dy, x, y, start} a one-finger drag step
//   (begin on its first step, whose delta is from the press); {type: 'two', begin, pan: {dx, dy}, scale, at: {x, y},
//   roll} a two-finger step (roll in radians, screen clockwise positive, 0 until TWIST_START_DEG).
// - up: {type: 'tap', x, y} a still single finger (AS1's click decides what it picks); {type: 'menu', x, y} the first
//   lift of a still two-finger tap (the midpoint of the presses); {type: 'end'} a drag ends; {type: 'none'}.
export function createTouchTracker({tapPx = TOUCH_TAP_PX, twistDeg = TWIST_START_DEG} = {}) {
  const fingers = new Map();   // id -> {x, y, startX, startY, moved}
  let multi = false;           // two fingers were down in this touch sequence
  let menuDone = false;
  let one = null;              // {id, started}
  let two = null;              // {ids, centre, distance, angle, twist, rolling, started}
  let lastUp = null;           // {id, type} the last lift's outcome (the click path asks tapAllowed after it)
  const pair = () => (two ? two.ids.map(id => fingers.get(id)) : null);
  const centreOf = ([a, b]) => ({x: (a.x + b.x) / 2, y: (a.y + b.y) / 2});
  const startTwo = () => {
    const ids = [...fingers.keys()].slice(0, 2);
    const [a, b] = ids.map(id => fingers.get(id));
    two = {ids, centre: centreOf([a, b]), distance: Math.hypot(b.x - a.x, b.y - a.y), angle: angleOf(a, b), twist: 0, rolling: false, started: false};
  };
  // A finger lifts: what its lift means (up() records it for tapAllowed).
  function lift(id) {
    const finger = fingers.get(id);
    if (!finger) return {type: 'none'};
    fingers.delete(id);
    if (!multi) {
      const wasOne = one;
      one = null;
      if (wasOne?.started) return {type: 'end'};
      return finger.moved ? {type: 'none'} : {type: 'tap', x: finger.x, y: finger.y};
    }
    // A two-finger sequence: the first lift decides the menu (both still, nothing started); the rest end it.
    const wasTwo = two;
    two = null;
    if (!menuDone && wasTwo) {
      menuDone = true;
      const still = !finger.moved && !wasTwo.started && wasTwo.ids.every(other => other === id || !fingers.get(other)?.moved);
      if (still) {
        const other = fingers.get(wasTwo.ids.find(item => item !== id));
        const a = {x: finger.startX, y: finger.startY}, b = other ? {x: other.startX, y: other.startY} : a;
        return {type: 'menu', x: (a.x + b.x) / 2, y: (a.y + b.y) / 2};
      }
      if (wasTwo.started) return {type: 'end'};
    }
    return {type: 'none'};
  }
  return {
    // `primary`: the event's isPrimary. A primary touch starts a new sequence: any finger still tracked lost its lift
    // (NV1b stack-top review, Minor 9: a stuck finger turned the next single touch into a two-finger gesture).
    down({id, x, y, primary = false}) {
      let reset = false;
      if (primary && fingers.size) {
        reset = Boolean(one?.started || two?.started);
        fingers.clear(); one = null; two = null; multi = false; menuDone = false;
      }
      if (fingers.size >= 2) return {type: 'ignore'};
      fingers.set(id, {x, y, startX: x, startY: y, moved: false});
      if (fingers.size === 1) { multi = false; menuDone = false; one = {id, started: false}; two = null; return {type: 'one', reset}; }
      const cancelOne = Boolean(one?.started);
      one = null;
      multi = true;
      startTwo();
      return {type: 'two', cancelOne};
    },
    move({id, x, y}) {
      const finger = fingers.get(id);
      if (!finger) return {type: 'none'};
      const lastX = finger.x, lastY = finger.y;
      finger.x = x; finger.y = y;
      if (Math.hypot(x - finger.startX, y - finger.startY) > tapPx) finger.moved = true;
      if (one && one.id === id && !multi) {
        if (!finger.moved) return {type: 'wait'};
        const begin = !one.started;
        one.started = true;
        return begin ? {type: 'one', begin, dx: x - finger.startX, dy: y - finger.startY, x, y, start: {x: finger.startX, y: finger.startY}}
          : {type: 'one', begin, dx: x - lastX, dy: y - lastY, x, y, start: {x: finger.startX, y: finger.startY}};
      }
      if (!two || !two.ids.includes(id)) return {type: 'none'};
      const fingersNow = pair();
      if (!two.started && !fingersNow.some(item => item.moved)) return {type: 'wait'};
      const begin = !two.started;
      two.started = true;
      const [a, b] = fingersNow;
      const centre = centreOf([a, b]);
      const distance = Math.hypot(b.x - a.x, b.y - a.y);
      const angle = angleOf(a, b);
      const turn = wrap(angle - two.angle);
      let roll = 0;
      two.twist += turn;
      if (!two.rolling && Math.abs(two.twist) * 180 / Math.PI >= twistDeg) { two.rolling = true; roll = two.twist; }
      else if (two.rolling) roll = turn;
      const step = {type: 'two', begin, pan: {dx: centre.x - two.centre.x, dy: centre.y - two.centre.y},
        scale: two.distance > 0 && distance > 0 ? distance / two.distance : 1, at: centre, roll};
      two.centre = centre; two.distance = distance; two.angle = angle;
      return step;
    },
    up({id}) {
      const result = lift(id);
      lastUp = {id, type: result.type};
      return result;
    },
    cancel(id = null) {
      // A cancel for a finger this tracker never took (a third finger, one on the page outside the canvas) changes
      // nothing (NV1b stack-top review, Major 2: it ended a live two-finger gesture).
      if (id !== null && !fingers.has(id)) return {type: 'none'};
      if (id === null) fingers.clear(); else fingers.delete(id);
      const started = Boolean(one?.started || two?.started);
      if (!fingers.size) { one = null; two = null; multi = false; menuDone = false; }
      else if (two && id !== null) two = null;
      return started ? {type: 'end'} : {type: 'none'};
    },
    // Did this finger's lift make a tap (the click path's to pick)? Never a finger of a two-finger sequence, never a drag.
    tapAllowed(id) { return lastUp?.id === id && lastUp.type === 'tap'; },
    get count() { return fingers.size; },
    get multi() { return multi; },
    get active() { return Boolean(one?.started || two?.started); },
  };
}
