// Card PN3: the Place Pin menu, opened by the chevron beside Place Pin in the pill (DECISIONS "New requests before the
// cards" item 1; "Final alignment round" 4A; "Plan review settled" items 7 and 10; plan review gaps 21, 22, 23, 29;
// UI pass 2 round 2 item 13A: it opens upward from the pill). Top to bottom:
//   the "n of m shown" line (only the filters and the user's hides count: a pin hidden by a cut or with its part is
//   still shown here, gap 22);
//   the filters, a group of checkboxes each, all on by default: Severity, Kind, Raised by (the names on this file's
//   pins), Attached to (what the pin is on);
//   Hide all, Show all (Show all clears the filters and every hide), Reset all heads.
// No Snap row: the tool row's Snap split is snap's one home (UI pass 2 round 4, 2A; card UX2).
// No help lines or descriptions (Jimmy: "no extra over explanatory text unless absolutely necessary").
// Opening the menu does not arm Place Pin. Filters and hides last for the session, per file, and are never stored on a
// pin. The filters reach the drawing through PN1's visibility model (pin-visibility.js filteredOutIds, the controller's
// setFilteredOut).
//
// Closing (gap 29): it registers with K1's close layer (dismiss.js): an outside pointer down closes it and a press on the
// model that closed it is consumed (it picks nothing, the orbit it starts still orbits); Escape closes it on the menu
// rung and gives focus back to the chevron. It opens upward, centred over the whole Place Pin button (UX2's split),
// above the Measure card when that shows (6A); at 390 as a sheet across the stage.
import {KIND_LABELS, PIN_KINDS, PIN_SEVERITIES, PIN_TARGETS, SEVERITY_LABELS, TARGET_LABELS, shownKind, shownSeverity} from './pin-model.js';
import {filteredOutIds, shownCount} from './pin-visibility.js';
import {UP_GAP, UP_TOP, upwardPlace} from './row.js';
import {bindMenuKeys} from './menu-keys.js';

// Port-facing copy (card PN3, Port-facing).
export const MENU_TEXT = Object.freeze({hideAll: 'Hide all', showAll: 'Show all', resetHeads: 'Reset all heads', label: 'Place Pin menu'});
export const countText = ({shown = 0, total = 0} = {}) => `${shown} of ${total} shown`;

// The filter groups, in menu order. Raised by takes its choices from the file's pins.
export const FILTER_GROUPS = Object.freeze([
  {key: 'severity', label: 'Severity', choices: PIN_SEVERITIES.map(value => [value, SEVERITY_LABELS[value]])},
  {key: 'kind', label: 'Kind', choices: PIN_KINDS.map(value => [value, KIND_LABELS[value]])},
  {key: 'raisedBy', label: 'Raised by', choices: null},
  {key: 'target', label: 'Attached to', choices: PIN_TARGETS.map(value => [value, TARGET_LABELS[value]])},
]);
export const FILTER_KEYS = Object.freeze(FILTER_GROUPS.map(group => group.key));
// Card 2.31 (CC67, 32.2 R10A, R4-2A): in the app the menu keeps Raised by and Attached to; Severity and Kind are the app's
// own Filter. The lab page keeps all four.
export const HOST_FILTER_KEYS = Object.freeze(['raisedBy', 'target']);
// Gap between the menu and the pill, and the menu's inset from the stage's edges.
export const MENU_GAP = UP_GAP;
export const MENU_WIDTH = 248;

// Filters are the values left unchecked, per group: all on (nothing unchecked) by default, and a new raiser or kind
// appears checked.
export const emptyFilters = () => Object.fromEntries(FILTER_KEYS.map(key => [key, new Set()]));
export const filtersActive = filters => FILTER_KEYS.some(key => filters?.[key]?.size > 0);
export function withFilter(filters, group, value, checked) {
  const next = Object.fromEntries(FILTER_KEYS.map(key => [key, new Set(filters?.[key] || [])]));
  if (!next[group]) return next;
  if (checked) next[group].delete(value);
  else next[group].add(value);
  return next;
}

// The name a pin's head shows: whoever raised it, else the current "Raised as" person (raiser.js shownRaiser), passed in.
export const raiserNameOf = (pin, raiserOf = () => null) => {
  const person = raiserOf(pin);
  return (person?.name || person?.initials || '').trim();
};

// A pin's value in each group, as the pin shows it: an old pin with no severity or kind reads as Major or Finding.
export function pinFacets(pin, raiserOf = () => null) {
  return {severity: shownSeverity(pin?.severity), kind: shownKind(pin?.kind), raisedBy: raiserNameOf(pin, raiserOf),
    target: PIN_TARGETS.includes(pin?.anchor?.target) ? pin.anchor.target : 'part'};
}

// Raised by's choices: the distinct names on this file's pins, A to Z, plus any name still unchecked (so a filter can be
// turned back on after its last pin is deleted).
export function raiserChoices(pins = [], raiserOf = () => null, filters = null) {
  const names = new Set((pins || []).map(pin => raiserNameOf(pin, raiserOf)).filter(Boolean));
  for (const name of filters?.raisedBy || []) names.add(name);
  return [...names].sort((a, b) => a.localeCompare(b)).map(name => [name, name]);
}

// The ids the filters leave out.
export const filteredIds = (pins, filters, raiserOf) => filteredOutIds(pins, filters, pin => pinFacets(pin, raiserOf));

// Everything the menu draws, from the state. Pure.
export function menuModel({pins = [], filters = emptyFilters(), userHidden = [], exempt = [], raiserOf = () => null, headAtRest = () => true, canMove = () => true,
  groupKeys = FILTER_KEYS} = {}) {
  const hidden = new Set(userHidden);
  // The open pin and a pin just saved are never filtered out (code review 2): they count as shown.
  const kept = new Set(exempt);
  const filteredOut = new Set(filteredIds(pins, filters, raiserOf).filter(id => !kept.has(id)));
  const count = shownCount(pins, {userHidden: hidden, filteredOut});
  const groups = FILTER_GROUPS.filter(group => groupKeys.includes(group.key)).map(group => ({key: group.key, label: group.label,
    choices: (group.choices || raiserChoices(pins, raiserOf, filters)).map(([value, label]) => ({value, label, checked: !filters?.[group.key]?.has(value)}))}))
    // A group with no choices (Raised by with no pins) is left out (code review 11).
    .filter(group => group.choices.length);
  const anyHidden = (pins || []).some(pin => hidden.has(pin?.id));
  return {
    count, countText: countText(count), groups,
    actions: {
      hideAll: count.shown > 0,
      showAll: anyHidden || filtersActive(filters),
      // Card L43 (2.22 review): only heads this person may move count; resetAllHeads skips the others.
      resetHeads: (pins || []).some(pin => !headAtRest(pin) && canMove(pin.id)),
    },
  };
}

// Filters per file, for the session (gap 22): a reload starts with every filter on.
export function createFilterSession() {
  const byFile = new Map();
  return {
    get(key) { return byFile.get(key || '') || emptyFilters(); },
    set(key, filters) { byFile.set(key || '', filters); return filters; },
    clear(key) { byFile.delete(key || ''); },
  };
}

// Where the menu opens, in the menu slot's px (13A, 6A). Desktop: centred over the whole Place Pin button (`anchor`, its
// main half and chevron as one, {left, right}), its bottom MENU_GAP above `floor` (the pill's top, or the Measure card's
// when it shows), row.js upwardPlace as the Measure menu. Phone (760 or less, PL1): a sheet across the stage, MENU_GAP from each
// side, over the same floor. It scrolls inside itself when the room is short.
export function menuPlacement({anchor, floor, slotWidth, slotHeight, width = MENU_WIDTH, phone = false, gap = MENU_GAP, top = UP_TOP}) {
  if (phone) {
    return {left: gap, right: gap, width: null, bottom: Math.round(slotHeight - floor + gap), maxHeight: Math.max(0, Math.floor(floor - gap - top)), sheet: true};
  }
  const shown = Math.min(width, slotWidth - 2 * gap);
  const place = upwardPlace({anchor, floor, width: shown, slotWidth, slotHeight, gap, top, edge: gap});
  return {left: place.left, right: null, width: shown, bottom: place.bottom, maxHeight: place.maxHeight, sheet: false};
}

// The menu's state and actions, without the DOM. `read()` gives {pins, userHidden (ids), exempt (ids a filter leaves
// shown: the open pin, a pin just saved), fileKey, raiserOf, headAtRest}; it is read once per call (code review 8).
// `on` runs the comment controller's actions: setFilteredOut(ids) (the controller skips an unchanged set), hideAll(),
// showAll() (the user's hides), resetAllHeads(), and status(text), the screen reader's message (code review 10: no
// visible notice).
export function createPlacePinState({read = () => ({}), on = {}, session = createFilterSession()} = {}) {
  const snapshot = () => read() || {};
  const filtersOf = state => session.get(state.fileKey || '');
  // `filtersChanged` says the user changed the filters; a plain re-apply (the pins changed) passes false, so a pin just
  // saved stays shown (PN3 stack-top review, Major 1).
  function apply(state = snapshot(), {filtersChanged = false} = {}) {
    const filters = filtersOf(state);
    const ids = filteredIds(state.pins || [], filters, state.raiserOf);
    // Card 2.31 (38.8A): whether "Attached to" leaves anything out; a pin-only filter, so the host's fold hides with it.
    on.setFilteredOut?.(ids, {filtersChanged, attachedTo: Boolean(filters?.target?.size)});
    return ids;
  }
  return {
    filters: (state = snapshot()) => filtersOf(state),
    apply,
    model(state = snapshot()) {
      const {pins = [], userHidden = [], exempt = [], raiserOf, headAtRest, canMove, groupKeys} = state;
      return menuModel({pins, filters: filtersOf(state), userHidden, exempt, raiserOf, headAtRest, canMove, groupKeys});
    },
    setFilter(group, value, checked) {
      const state = snapshot();
      session.set(state.fileKey || '', withFilter(filtersOf(state), group, value, checked));
      return apply(state, {filtersChanged: true});
    },
    hideAll() {
      const count = on.hideAll?.() || 0;
      on.status?.('All pins hidden.');
      return count;
    },
    // Show all clears the filters and every hide.
    showAll() {
      const state = snapshot();
      session.set(state.fileKey || '', emptyFilters());
      const count = on.showAll?.() || 0;
      apply(state, {filtersChanged: true});
      on.status?.('All pins shown.');
      return count;
    },
    resetHeads() {
      const count = on.resetAllHeads?.() || 0;
      on.status?.(count === 1 ? 'One head back at rest.' : `${count} heads back at rest.`);
      return count;
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The DOM
// ---------------------------------------------------------------------------------------------------------------------

// `read()` and `on` as createPlacePinState. `chevron` is UX2's #pill-place-menu, `anchor()` the whole Place Pin split,
// `floor()` the top the menu opens above (the pill's, the Measure card's when it shows, or AN1's bar in #bars-slot), in client px. `phone()` says
// whether the phone rules apply. `layer` is K1's close layer (dismiss.js).
export function createPlacePinMenu({doc = globalThis.document, slot, chevron, anchor = () => chevron, floor = () => anchor().getBoundingClientRect().top,
  read, on = {}, phone = () => false, layer, onOpenChange = () => {}}) {
  const core = createPlacePinState({read, on: {...on, status: text => announce(text)}});
  const menu = doc.createElement('div');
  menu.className = 'panel menu place-pin-menu';
  menu.id = 'place-pin-menu';
  menu.setAttribute('role', 'dialog');
  menu.setAttribute('aria-label', MENU_TEXT.label);
  menu.tabIndex = -1;
  menu.hidden = true;
  slot.append(menu);
  // UX2 built the chevron disabled until this card; it opens the menu now.
  chevron.removeAttribute('aria-disabled');
  chevron.setAttribute('aria-haspopup', 'dialog');
  chevron.setAttribute('aria-controls', menu.id);
  chevron.setAttribute('aria-expanded', 'false');

  let open = false;
  let handle = null;
  let lastKey = '';
  // The action messages go to the screen reader only (code review 10); the count line shows the result.
  const live = doc.createElement('span');
  live.className = 'sr-only';
  live.setAttribute('role', 'status');
  slot.append(live);
  function announce(text) {
    live.textContent = '';
    live.textContent = text;
  }

  // Built once per shape (the raiser names), then only the checks, the count and the enabled states change, so focus
  // stays on the control the user is on.
  function build(view) {
    const key = JSON.stringify(view.groups.map(group => [group.key, group.choices.map(choice => choice.value)]));
    if (key === lastKey) return;
    lastKey = key;
    const parts = [`<p class="ppm-count" id="place-pin-menu-count"></p>`, '<div class="menu-sep" role="separator"></div>'];
    for (const group of view.groups) {
      const labelId = `ppm-group-${group.key}`;
      parts.push(`<div class="ppm-group" role="group" aria-labelledby="${labelId}"><div class="menu-label ppm-label" id="${labelId}">${escapeHtml(group.label)}</div><div class="ppm-choices">`);
      for (const choice of group.choices) {
        parts.push(`<label class="row ppm-check" title="${escapeHtml(choice.label)}"><input type="checkbox" data-group="${group.key}" value="${escapeHtml(choice.value)}"><span class="ppm-check-label">${escapeHtml(choice.label)}</span></label>`);
      }
      parts.push('</div></div>');
    }
    parts.push('<div class="menu-sep" role="separator"></div>');
    parts.push(`<button class="row row-md ppm-action" type="button" data-action="hide-all">${MENU_TEXT.hideAll}</button>`);
    parts.push(`<button class="row row-md ppm-action" type="button" data-action="show-all">${MENU_TEXT.showAll}</button>`);
    parts.push(`<button class="row row-md ppm-action" type="button" data-action="reset-heads">${MENU_TEXT.resetHeads}</button>`);
    menu.innerHTML = parts.join('');
  }

  function render(state) {
    const view = core.model(state);
    build(view);
    menu.querySelector('.ppm-count').textContent = view.countText;
    for (const group of view.groups) {
      for (const choice of group.choices) {
        const box = [...menu.querySelectorAll(`input[data-group="${group.key}"]`)].find(input => input.value === choice.value);
        if (box && box.checked !== choice.checked) box.checked = choice.checked;
      }
    }
    const enable = {'hide-all': view.actions.hideAll, 'show-all': view.actions.showAll, 'reset-heads': view.actions.resetHeads};
    for (const button of menu.querySelectorAll('[data-action]')) {
      const enabled = Boolean(enable[button.dataset.action]);
      button.disabled = !enabled;
      button.classList.toggle('s-disabled', !enabled);
    }
    return view;
  }

  // Placed over the pill, in the menu slot's px.
  function position() {
    if (!open) return;
    const at = anchor().getBoundingClientRect();
    const box = slot.getBoundingClientRect();
    const place = menuPlacement({anchor: {left: at.left - box.left, right: at.right - box.left}, floor: floor() - box.top, slotWidth: box.width, slotHeight: box.height,
      phone: phone()});
    menu.classList.toggle('is-sheet', place.sheet);
    Object.assign(menu.style, {left: `${place.left}px`, right: place.right == null ? '' : `${place.right}px`, width: place.width == null ? '' : `${place.width}px`,
      bottom: `${place.bottom}px`, maxHeight: `${place.maxHeight}px`});
  }

  function show({keyboard = false} = {}) {
    if (open) return;
    open = true;
    lastKey = '';
    render();
    menu.hidden = false;
    chevron.setAttribute('aria-expanded', 'true');
    chevron.classList.add('s-open');
    position();
    handle = layer?.openLayer(menu, {kind: 'menu', key: 'place-pin', opener: chevron, onClose: ({reason}) => finish(reason)}) || null;
    // From the keyboard the first control takes focus; from a pointer the menu does (no row shows a focus ring).
    const first = focusables()[0];
    if (keyboard && first) first.focus({preventScroll: true});
    else menu.focus({preventScroll: true});
    onOpenChange(true);
  }

  // The one closing path. Escape (and a keyboard close) gives focus back to the chevron; a pointer close leaves it where
  // the pointer went.
  function finish(reason = 'program') {
    if (!open) return false;
    open = false;
    handle = null;
    const hadFocus = menu.contains(doc.activeElement);
    menu.hidden = true;
    chevron.setAttribute('aria-expanded', 'false');
    chevron.classList.remove('s-open');
    if (reason === 'escape' || reason === 'opener' || (hadFocus && reason === 'program')) chevron.focus({preventScroll: true});
    onOpenChange(false);
    return true;
  }

  function close(reason = 'program') {
    if (!open) return false;
    if (handle) return handle.close(reason);
    return finish(reason);
  }

  const focusables = () => [...menu.querySelectorAll('input, button')].filter(element => !element.disabled);

  // The chevron: Enter or Space (a click with no pointer) opens with the first control focused.
  chevron.addEventListener('click', event => {
    if (open) close('opener');
    else show({keyboard: event.detail === 0});
  });

  menu.addEventListener('change', event => {
    const input = event.target;
    const group = input.dataset?.group;
    if (!group) return;
    core.setFilter(group, input.value, input.checked);
    render();
  });

  menu.addEventListener('click', event => {
    const button = event.target.closest?.('[data-action]');
    if (!button || button.disabled) return;
    const action = button.dataset.action;
    if (action === 'hide-all') core.hideAll();
    else if (action === 'show-all') core.showAll();
    else if (action === 'reset-heads') core.resetHeads();
    // A disabled button would drop focus to the page: keep it in the menu.
    const view = render();
    if (button.disabled) (focusables()[0] || menu).focus({preventScroll: true});
    return view;
  });

  // Space belongs to the control it is on (a checkbox, a button, the switch), never to the lab's Space shortcut (View),
  // even with the menu itself focused (code review 9).
  menu.addEventListener('keydown', event => {
    if (event.key === ' ') { event.stopPropagation(); if (event.target === menu) event.preventDefault(); }
  });
  // Up and Down move through the controls, Home and End to the ends; Tab moves as usual (the lab's one roving rule).
  bindMenuKeys(menu, {items: focusables, doc});

  (doc.defaultView || globalThis).addEventListener?.('resize', () => position()); // Card L3: the viewer's window

  return {
    get open() { return open; },
    get element() { return menu; },
    get filters() { const current = core.filters(); return Object.fromEntries(FILTER_KEYS.map(key => [key, [...current[key]]])); },
    get model() { return core.model(); },
    show,
    close,
    // Escape's menu rung.
    escape: () => close('escape'),
    // After a file opens, and whenever the pins change: the filters are applied again and an open menu redraws.
    refresh() {
      const state = read() || {};
      core.apply(state);
      if (open) { render(state); position(); }
    },
    position,
    // For tests and the harness: set one filter as a click would.
    setFilter(group, value, checked) { core.setFilter(group, value, checked); if (open) render(); },
  };
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, char => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[char]));
}
