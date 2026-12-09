// Card L42 (port 2.21, 34.3A, 39 F2A, 39 M3B, design D3 "States"): the viewer's frame while its model is not on screen
// yet. 'preparing' (the host converts on the server, viewer.showPreparing()): a centred spinner with "Preparing 3D view";
// the tool row keeps its band with nothing in it; no tree, bottom pill, view pill, cube or canvas; the notice lane waits;
// the side card shows. 'failed' (the host's conversion failed): the same frame without the spinner, the lab's line
// carrying the failure. null: the lab's frame as always. The look is frame.css's (x-frame-state); the spinner is the app's
// recipe (32 px ring, 2 px accent, open top, 12 px to the words, secondary text) on the lab's tokens (frame-states board 1).
export const PREPARING_TEXT = 'Preparing 3D view';
// Card L29 (port 2.16c, 39 F2A, frame-states board 1 "A large file downloading", PK11 A): a host's viewer downloading a
// model whose answer carries its length: the same spinner with "Loading model" and "{loaded} of {total} MB" under it.
export const LOADING_TEXT = 'Loading model';
// Megabytes as the board writes them: one decimal under 100 ("38.4"), whole from 100 ("112").
const mb = bytes => { const value = bytes / 1e6; return value >= 100 ? String(Math.round(value)) : value.toFixed(1); };
export const bytesLine = (loaded, total) => `${mb(Math.min(loaded, total))} of ${mb(total)} MB`;

export function createFrameState({body, stage, doc = globalThis.document}) {
  let state = null;
  let spinner = null, words = null, count = null;
  function drawSpinner() {
    if (spinner) return spinner;
    spinner = doc.createElement('div');
    spinner.className = 'x-prep';
    spinner.setAttribute('role', 'status');
    const ring = doc.createElement('span');
    ring.className = 'x-prep-spin';
    ring.setAttribute('aria-hidden', 'true');
    words = doc.createElement('p');
    words.className = 'x-prep-text';
    words.textContent = PREPARING_TEXT;
    count = doc.createElement('p');
    count.className = 'x-prep-bytes';
    count.hidden = true;
    spinner.append(ring, words, count);
    stage.append(spinner);
    return spinner;
  }
  return {
    get state() { return state; },
    // `bytes` (card L29): {loaded, total} for 'loading'.
    set(next, {bytes = null} = {}) {
      state = next === 'preparing' || next === 'failed' || next === 'loading' ? next : null;
      if (state) body.dataset.frameState = state; else delete body.dataset.frameState;
      if (state === 'preparing' || state === 'loading') {
        const shown = drawSpinner();
        shown.hidden = false;
        const text = state === 'loading' ? LOADING_TEXT : PREPARING_TEXT;
        if (words.textContent !== text) words.textContent = text;
        const line = state === 'loading' && bytes ? bytesLine(bytes.loaded, bytes.total) : '';
        count.hidden = !line;
        if (count.textContent !== line) count.textContent = line;
      } else if (spinner) spinner.hidden = true;
      return state;
    },
  };
}
