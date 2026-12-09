// Card 2.47 (batch-1 F3; R2 5A, R3 8A, R4 7A, G9 B; overnight calls 7 and 12): the module's own confirm, drawn on the lab
// page and in a host alike. The shortcuts overlay's scrim and box (`.x-scrim`, `.x-ov`, shortcuts-overlay.css) with a 6 px
// blur behind the scrim, centred (confirm-box.css): the lab's red "!" ring (`.x-notice-ring` in `--status-error`) before
// the title, the body line under it, then Cancel (the quiet ghost button) and the confirm button to its right, red for
// `danger` (`btn-danger` on `--status-error`; in Dark the token stays as it is, call 7). The scrim is `position: fixed;
// inset: 0`, so the blur covers the whole page, in the app too (R2 5A "full background blur", call 12).
//
// It is `role="alertdialog"` with `aria-modal`, labelled by its title and described by its body. Focus starts on Cancel
// and focus stays inside: Tab walks the two buttons from anywhere, and a focus that lands outside goes back to Cancel.
// Escape is Cancel through the lab's Escape ladder (main.js, the `menu` rung), as for the pin discard question; the keydown
// gate (main.js) returns while it is open, so letters do nothing behind it. A press on the scrim is Cancel, as the pin
// discard question's backdrop is Keep editing (review fix 1). Focus goes back to `returnFocus()` (the stage) when it closes.
//
// `askConfirm({title, body, confirmLabel, danger})` shows it and gives a promise of true (the confirm button) or false
// (Cancel, Escape, `cancel()`, a newer question replacing it, `dispose()`). 2.53 reuses it for an emptied text callout.

let boxes = 0;

// Card 2.47 (batch-1 R3 8A, G9 B; D11): the words of the question before a callout with open issues raised from it is
// deleted. {name} is the callout's name as Raise issue titles it (call 10). With no open issue there is no body line (the
// title alone, as 2.53 asks for an emptied text; R4 18A, R6 12A).
export function calloutDeleteWords({name = '', count = 0} = {}) {
  const title = `Delete ${name}?`;
  if (!(count > 0)) return {title, body: null};
  return {title, body: count === 1 ? 'The issue raised from it stays on its spot.' : `The ${count} issues raised from it stay on their spots.`};
}

export function createConfirmBox({doc = globalThis.document, host, returnFocus = () => null, onChange = () => {}} = {}) {
  const id = `x-confirm-${++boxes}`;
  const make = (tag, className, text) => {
    const element = doc.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const scrim = make('div', 'x-scrim x-confirm-scrim');
  scrim.hidden = true;
  const dialog = make('section', 'x-ov x-confirm');
  dialog.id = id;
  dialog.hidden = true;
  dialog.setAttribute('role', 'alertdialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', `${id}-title`);
  const head = make('div', 'x-ov-head x-confirm-head');
  const icon = make('span', 'x-confirm-icon');
  icon.setAttribute('aria-hidden', 'true');
  const ring = make('span', 'x-notice-ring', '!');
  ring.setAttribute('aria-hidden', 'true');
  icon.append(ring);
  const title = make('strong', 'x-ov-title x-confirm-title');
  title.id = `${id}-title`;
  head.append(icon, title);
  const body = make('p', 'x-confirm-body');
  body.id = `${id}-body`;
  const actions = make('div', 'x-confirm-actions');
  const cancelButton = make('button', 'btn btn-ghost is-frame x-confirm-cancel');
  cancelButton.type = 'button';
  cancelButton.dataset.confirm = 'cancel';
  const okButton = make('button', 'btn is-frame x-confirm-ok');
  okButton.type = 'button';
  okButton.dataset.confirm = 'ok';
  actions.append(cancelButton, okButton);
  dialog.append(head, body, actions);
  scrim.append(dialog);
  host?.append(scrim);

  let pending = null;
  let disposed = false;
  // Card 2.47 review fix 1: while a question is open, focus never leaves it. A focus that lands outside the dialog goes back
  // to Cancel, and Tab runs from the document (capture), so a Tab from anywhere comes inside. Held only while it is open.
  const onFocusIn = event => {
    if (!pending || dialog.contains(event.target)) return;
    cancelButton.focus({preventScroll: true});
  };
  const onTab = event => {
    if (event.key !== 'Tab' || !pending) return;
    event.preventDefault();
    const order = [cancelButton, okButton];
    const at = order.indexOf(doc.activeElement);
    order[at < 0 ? 0 : (at + (event.shiftKey ? -1 : 1) + order.length) % order.length].focus({preventScroll: true});
  };
  let trapped = false;
  const trap = on => {
    if (on === trapped) return;
    trapped = on;
    const method = on ? 'addEventListener' : 'removeEventListener';
    doc[method]?.('focusin', onFocusIn, true);
    doc[method]?.('keydown', onTab, true);
  };

  function words({title: titleText = '', body: bodyText = null} = {}) {
    title.textContent = String(titleText ?? '');
    const said = typeof bodyText === 'string' && bodyText.trim() ? bodyText : null;
    body.textContent = said || '';
    body.hidden = !said;
    if (said) dialog.setAttribute('aria-describedby', body.id); else dialog.removeAttribute('aria-describedby');
  }

  // Close with its answer: the promise settles, the box hides, focus goes back (the stage).
  function settle(answer, {focus = true} = {}) {
    if (!pending) return false;
    const {resolve} = pending;
    pending = null;
    trap(false);
    scrim.hidden = true;
    dialog.hidden = true;
    if (focus) { try { returnFocus()?.focus?.({preventScroll: true}); } catch (error) { (globalThis.reportError || console.error)(error); } }
    onChange(false);
    resolve(answer);
    return true;
  }

  function askConfirm({title: titleText = '', body: bodyText = null, confirmLabel = 'Delete', cancelLabel = 'Cancel', danger = true} = {}) {
    if (disposed) return new Promise(() => {});
    // A newer question replaces an open one, which answers Cancel.
    if (pending) settle(false, {focus: false});
    words({title: titleText, body: bodyText});
    cancelButton.textContent = cancelLabel;
    okButton.textContent = confirmLabel;
    okButton.className = `btn ${danger ? 'btn-danger' : 'btn-secondary'} is-frame x-confirm-ok`;
    icon.hidden = !danger;
    const promise = new Promise(resolve => { pending = {resolve}; });
    scrim.hidden = false;
    dialog.hidden = false;
    onChange(true);
    trap(true);
    cancelButton.focus({preventScroll: true});
    return promise;
  }

  cancelButton.addEventListener('click', () => settle(false));
  okButton.addEventListener('click', () => settle(true));
  // Card 2.47 review fix 1 (overturns overnight call 5): a press on the scrim answers Cancel, as the pin discard question's
  // backdrop answers its safe choice (comments-panel.js createDiscardConfirm), and never moves focus; a press on the
  // dialog outside its two buttons keeps focus where it is; the scrim has no right-click menu.
  scrim.addEventListener('pointerdown', event => {
    if (dialog.contains(event.target)) {
      if (!event.target?.closest?.('[data-confirm]')) event.preventDefault();
      return;
    }
    event.preventDefault();
    settle(false);
  });
  scrim.addEventListener('contextmenu', event => { event.preventDefault(); });

  return {
    askConfirm,
    // Escape (the menu rung), a host's removal of what is asked about (quietly): the question answers Cancel.
    cancel: ({focus = true} = {}) => settle(false, {focus}),
    // New words while it is open (a host renamed the callout, its count changed).
    update(next) { if (pending) words(next); },
    get open() { return Boolean(pending); },
    get element() { return dialog; },
    dispose() {
      disposed = true;
      // The viewer is going: nothing continues after dispose (the question never answers).
      pending = null;
      trap(false);
      scrim.remove();
    },
  };
}
