// Card 2.10a (6.3b, CC81, R3-9A): kept measurements through services.measurements, moved here from main.js by the 2.10
// fix round so its order can be tested. Each new model loads its list first; a change the person makes before that answer
// is saved right after it (never before: the list would lose what the host has). The list is tagged with the shown
// model's bundle (the host's LoadRequest.bundleId, else the display's). Records made on an earlier conversion are not
// kept, and the lab's line says so once per viewer. Refusals are quiet (logged).
// 2.10a review fix 5: a refused load keeps saves off for that model (logged), so a Keep never replaces the host's list with
// this session's records alone.
// attach-cad-index-after-view (design Decision 3): while a view is on screen (the model's index is still being made) no
// list is open: `close()` reads and saves nothing, and `open` follows when the index is attached.

// The one-time note for kept measurements made on an earlier conversion (W9, approved as drawn, 59.8).
export const KEPT_EARLIER_NOTE = 'These measurements were made on an earlier conversion of this model. They will not be kept.';

// `load`, `save`: the host's services.measurements; `history()`: the Measure history's records; `restore(list)`: the
// host's records for this model back into History; `say(text)`: the lab's line; `guard(promise)`: the viewer's lifetime
// (an answer after dispose never arrives); `report(error)`: where refusals are logged.
export function createKeptSync({load, save, history = () => [], restore = () => {}, say = () => {}, guard = promise => promise, report = error => console.error(error)}) {
  let epoch = 0, bundle = null, ready = false, waiting = false, off = false, noteShown = false;
  function send() {
    if (!bundle || off) return;
    if (!ready) { waiting = true; return; }
    waiting = false;
    const list = {bundleId: bundle, items: history() || []};
    guard(Promise.resolve().then(() => save(list))).catch(error => report(error));
  }
  return {
    // A new model on screen: its list comes back before any save.
    open(bundleId) {
      const mine = ++epoch;
      bundle = bundleId;
      ready = false;
      waiting = false;
      off = false;
      guard(Promise.resolve().then(() => load())).then(list => {
        if (mine !== epoch) return;
        const items = Array.isArray(list?.items) ? list.items : [];
        const madeOn = record => record?.bundleId ?? list?.bundleId ?? null;
        const current = items.filter(record => madeOn(record) === bundleId);
        const earlier = items.some(record => madeOn(record) !== null && madeOn(record) !== bundleId);
        if (current.length) restore(current);
        if (earlier && !noteShown) { noteShown = true; say(KEPT_EARLIER_NOTE); }
        ready = true;
        if (waiting || earlier) send();
      }, error => {
        if (mine !== epoch) return;
        off = true;
        waiting = false;
        report(Object.assign(new Error('Kept measurements: the load was refused, so nothing is saved for this model.'), {cause: error}));
      });
    },
    // A view on screen: no model's list is open. Nothing is read; a change saves nothing (not under the previous model's
    // bundle either); an answer still on its way for the previous model restores nothing.
    close() {
      epoch += 1;
      bundle = null;
      ready = false;
      waiting = false;
      off = false;
    },
    // After each change the person makes to History.
    changed: () => send(),
    get state() { return {bundle, ready, waiting, off}; },
  };
}
