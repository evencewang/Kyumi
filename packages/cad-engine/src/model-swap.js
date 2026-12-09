// Card L24 (port 2.13; E2A, R2-12A, 30.3A, design D2 "Load"): while a rebuilt model is pending the viewer keeps the one on
// screen, and the new one is swapped in only when the camera is at rest, so a model never changes under a drag, a glide
// or a wheel turn. No DOM; the clock and timers are injected.

// The wheel is quiet this long before the camera counts as resting (main.js WHEEL_QUIET_MS, the hover's own rule).
export const SWAP_QUIET_MS = 120;
// How often a waiting swap looks again.
export const SWAP_POLL_MS = 100;

// The camera is at rest: no drag of the view (a press on the model, the explode slider held), no glide or pin flight
// running, and no wheel turn (nor a held arrow key's turn or pan, main.js) in the last `quietMs`. CC84: the lab page's
// Open STEP and Sample part wait too.
export function cameraAtRest({dragging = false, gliding = false, lastWheelAt = -Infinity, now = 0, quietMs = SWAP_QUIET_MS} = {}) {
  return !dragging && !gliding && now - lastWheelAt >= quietMs;
}

// Resolves true once `atRest()` holds (at once when it already does), or false as soon as `stillWanted()` fails (a newer
// load, a dispose): the caller then drops the model it holds.
export function waitForRest({atRest, stillWanted = () => true, setTimer = setTimeout, pollMs = SWAP_POLL_MS}) {
  return new Promise(resolve => {
    const look = () => {
      if (!stillWanted()) { resolve(false); return; }
      if (atRest()) { resolve(true); return; }
      if (!setTimer(look, pollMs)) resolve(false); // a disposed viewer schedules nothing
    };
    look();
  });
}
