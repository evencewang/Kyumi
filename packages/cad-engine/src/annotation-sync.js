// Card L16 (port 2.10a; D2 services.annotations, 7.3b): the GD&T items a host owns are saved through its annotations
// service. The lab keeps writing its own store as before; after each committed change (the lab's Undo step for GD&T,
// gdt-controller.js recordStep) the items are compared with what the host last had, and each added or edited item is
// saved and each gone one removed, in order, one call at a time, with the version the host gave (7.3b: last save wins; a
// removal of an item already gone counts as removed). What the host pushes (commands.annotations.*) and a newly opened
// model are taken as the host's, so nothing is sent back for them. Refusals are reported; card 2.66 (CC185): with `revert`,
// the refused item goes back to the host's copy (a refused new item goes, a refused removal comes back), as a refused pin
// move puts the pin back.
// attach-cad-index-after-view (design Decision 2): `closed()` answers true while a view is on screen (the model's index
// is still being made, and the lab's store keeps no item). Then nothing a host pushes is recorded as the host's and no
// change is sent: with the store empty, the next committed change (an Undo of anything) would otherwise ask the host to
// remove every item it pushed. The sync keeps no state of its own for this: it follows `closed()` call by call.

// The fields the host keeps beside the lab's item (D2 AnnotationView): not part of the comparison.
const HOST_FIELDS = ['version', 'addedBy'];
const keyOf = item => JSON.stringify(Object.fromEntries(Object.entries(item || {}).filter(([name]) => !HOST_FIELDS.includes(name))));

// Card 2.10a: a GD&T save the host refused (W7, approved as drawn, 59.8); red, the failure kind (59.7 A, 39 M3B).
export const annotationSaveFailedLine = error => `Could not save the GD&T: ${error?.message || String(error)}`;
// Card 01a (KYU-275, Q10A): a removal the host refused says delete (the same red line).
export const annotationDeleteFailedLine = error => `Could not delete the GD&T: ${error?.message || String(error)}`;
export const ANNOTATION_SAVE_FAILED_KIND = Object.freeze({kind: 'error'});
// 7.3b's notice when another person's save arrives (commands.annotations.upsert with changedBy; W16, approved as drawn, 59.8).
export const annotationChangedLine = name => `${name} changed this GD&T. It now shows their version.`;
// Card 2.10b (7.3b, M5A): an undo or redo someone else's change overtook; its step is dropped (W8, approved as drawn, 59.8).
export const annotationUndoSkippedLine = name => `Undo skipped: ${name} changed this GD&T since.`;

export function createAnnotationSync({items = () => [], save, remove, report = () => {}, undoSkipped = () => {}, say = () => {}, revert = null, closed = () => false}) {
  let known = new Map(); // id -> the item's key as the host has it
  let hosted = new Map(); // Card 2.66: id -> the item as the host has it (what a refusal puts back)
  const versions = new Map();
  const queue = [];
  let busy = false;
  const keepVersion = (id, answer) => { if (typeof answer?.version === 'string' && answer.version) versions.set(id, answer.version); };
  const idOf = entry => entry.remove ? entry.id : entry.item.id;
  // 2.10a review fix 4: a push of an item (seen, forget) supersedes what is queued for it.
  const unqueue = id => { for (let index = queue.length - 1; index >= 0; index -= 1) if (idOf(queue[index]) === id) queue.splice(index, 1); };
  function run() {
    if (busy || !queue.length) return;
    const next = queue.shift();
    const id = idOf(next);
    // 2.10a review fix 4: a save whose item changed again since it was queued goes with that later change (skipped here);
    // otherwise the item as it is now is sent, not the queued copy (the copy when the item is no longer on the model).
    if (!next.remove && known.has(id) && known.get(id) !== next.key) { run(); return; }
    busy = true;
    const item = next.remove ? null : structuredClone(items().find(each => each?.id === id) ?? next.item);
    const call = next.remove
      ? Promise.resolve().then(() => remove(id, versions.get(id) ?? ''))
      : Promise.resolve().then(() => save(item, versions.get(id)));
    call.then(answer => {
      if (next.remove) { versions.delete(id); hosted.delete(id); }
      else { keepVersion(id, answer); hosted.set(id, structuredClone(item)); }
    }, error => {
      // Card 2.10b (18.3A): a Stale on an undo's or redo's save drops that step (the host re-reads the item); the rest of
      // that step's changes go too.
      if (next.cause && typeof error?.byName === 'string' && error.byName) {
        for (let index = queue.length - 1; index >= 0; index -= 1) if (queue[index].cause === next.cause) queue.splice(index, 1);
        undoSkipped(next.cause);
        say(annotationUndoSkippedLine(error.byName), {kind: 'warning'});
        return;
      }
      // 2.10a review fix 3: a refused save or removal is not what the host has: unless something newer came since, the
      // item's last known state goes back, so the next committed change sends it again.
      if (next.remove ? !known.has(id) : known.get(id) === next.key) {
        // Card 2.66 (CC185, S21): with `revert`, the lab's item goes back to the host's copy (or goes, when the host never
        // had it), so the host and the lab agree again and nothing is sent again for it.
        if (typeof revert === 'function' && (!next.remove || hosted.has(id))) {
          const back = hosted.has(id) ? structuredClone(hosted.get(id)) : null;
          if (back) known.set(id, keyOf(back)); else known.delete(id);
          try { revert(id, back); } catch (failure) { (globalThis.reportError || console.error)(failure); }
        } else if (next.was === undefined) known.delete(id); else known.set(id, next.was);
      }
      report(error, next);
    }).finally(() => { busy = false; run(); });
  }
  return {
    // The host's own items (a push, or the items of a model just opened): its versions are kept, nothing is sent.
    // `list` is what the host sent; the comparison keys come from the lab's own copies (`items()`, after the store's
    // normalizing), so an item the host sent is never sent back.
    seen(list = [], {replace = false} = {}) {
      if (replace) { known = new Map(); hosted = new Map(); }
      // A view on screen: a replace still forgets the earlier model's items; nothing new is recorded.
      if (closed()) return;
      const stored = new Map(items().map(item => [item?.id, item]));
      for (const item of list) {
        if (!item?.id) continue;
        unqueue(item.id); // 2.10a review fix 4
        known.set(item.id, keyOf(stored.get(item.id) ?? item));
        hosted.set(item.id, structuredClone(stored.get(item.id) ?? item));
        if (typeof item.version === 'string' && item.version) versions.set(item.id, item.version);
      }
    },
    forget(id) { unqueue(id); known.delete(id); hosted.delete(id); versions.delete(id); }, // 2.10a review fix 4: a host removal wins
    // After a committed change: send what differs from what the host has.
    // `cause`: the Undo step being walked (card 2.10b); its saves carry it.
    changed({cause = null} = {}) {
      if (closed()) return; // A view on screen: nothing is the host's to compare with, so nothing is sent.
      const now = items();
      const ids = new Set();
      for (const item of now) {
        if (!item?.id) continue;
        ids.add(item.id);
        const key = keyOf(item);
        if (known.get(item.id) === key) continue;
        const was = known.get(item.id);
        known.set(item.id, key);
        queue.push({item: structuredClone(item), key, was, cause});
      }
      for (const id of [...known.keys()]) if (!ids.has(id)) { const was = known.get(id); known.delete(id); queue.push({remove: true, id, was, cause}); }
      run();
    },
    get pending() { return queue.length + (busy ? 1 : 0); },
  };
}
