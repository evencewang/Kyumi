import {CHOOSE_KIND, CHOOSE_SEVERITY, headAtRest, kindLabel, kindOf, KIND_LABELS, PART_HIDDEN_MARKER, USER_HIDDEN_MARKER, PIN_KINDS, PIN_SEVERITIES, SEVERITY_LABELS, severityLabel, severityOf,
  shownKind, featureWord, targetText} from './pin-model.js';
import {severityKey} from './marks.js';
import {createPinHead, setHeadFace} from './pin-head.js';
import {glyph} from './row-glyphs.js';
import {hasDrawing} from './drawings.js';

// The lab's stand-in side card (card U4; BEHAVIOUR 10; DECISIONS "The lab gets the new UI before the freeze", follow-up
// "List, opened issue, composer"). One Comments panel in the side card with three faces:
//   list     the issues as tiles (card IT1): the kind glyph in the severity colour, the title, the sentence ("Major
//            question on a vertex") with the raiser's name; the Drawing chip, "Hidden by cut" and "Part hidden" badges
//            and the re-find note; Delete on hover; a tile opens its issue and flies to it;
//   issue    the opened issue: back to the list, the title, Kind and Severity chips, the description, and "Pinned on this
//            model" with See inside and Pin actions (Move spot, Reset head);
//   compose  the New issue composer, open while a draft is placed: title, Kind, Severity, description, Cancel and Save.
// No comment thread, no people and no permissions. The app keeps its own issue system; this only lets pins be placed,
// saved, opened and removed in the lab.

const SVG = 'http://www.w3.org/2000/svg';
const svgElement = (name, attributes = {}) => {
  const element = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
  return element;
};
// Card AN1 (I4): the tile's "Drawing" chip (and PN2's hover card's): the pen at 12 px and the word.
export function drawingChip(doc = document) {
  const chip = doc.createElement('span');
  chip.className = 'x-drawchip';
  chip.innerHTML = `${glyph('pen', 12)}<span>Drawing</span>`;
  return chip;
}
const element = (tag, className = '', text = null) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== null) node.textContent = text;
  return node;
};

// The pin head sizes where a pin shows in the card (turn 4, 1B-b: "the same head, smaller"): 24 in the "Pinned on this
// model" row and the composer foot, 20 in the severity chip. An issue tile has no head (card IT1 item 5).
export const LIST_HEAD_PX = 24;
export const BADGE_HEAD_PX = 20;
// Card IT1 item 2 (Jimmy, 28 Sep): the list's text on a model with no pins. The filtered text stays FILTERED_EMPTY.
export const LIST_EMPTY = 'No issues yet. Press C to place a pin.';

// The list head (card L1; "wherever a pin shows, it uses the same head, smaller if needed"): the pin head drawn in a
// 36-unit square at `size` px. It keeps the severity word as its label (F4 correction 9) and the raiser in its hover
// title. `severity` 'draft' draws the grey dashed ring of a pin still being placed.
export function pinListHead(severity, raiser = null, size = LIST_HEAD_PX) {
  const icon = element('span', 'pin-sev pin-list-head');
  icon.dataset.severity = severity === 'draft' ? 'draft' : severityKey(severity);
  const head = createPinHead({className: 'pin-list-head-svg', size: 36, scale: size / 36});
  setHeadFace(head, raiser);
  icon.dataset.face = head.dataset.face;
  icon.append(head);
  icon.setAttribute('role', 'img');
  icon.setAttribute('aria-label', severityLabel(severity));
  icon.title = raiser?.name ? `${severityLabel(severity)}, raised by ${raiser.name}` : severityLabel(severity);
  return icon;
}

// The kind glyphs (turn 4, 1H-b; borrowed by the canvas from the MNT thread composer's kind tabs), 16-unit grid, filled
// with currentColor: blocker a no-entry disc, finding a magnifier, question a speech bubble with a question mark, note a
// bookmark.
// Card 2.49 (batch-1 F8, G6 B): the question is candidate B (`fixes-b1/capture-b/glyphs.mjs`), its 1.6 stroke bubble
// (tail at the lower left, round joins) turned into a filled ring, and the old question mark at 82 percent inside
// (translate(8 6.85) scale(.82) translate(-7.9 -8.2)). Two paths, the ring then the mark; the ring's hole winds the other
// way, so it fills the same under nonzero and evenodd. The app's IssueKindGlyph.tsx copies these strings (5.15, call 18).
export const KIND_GLYPHS = Object.freeze({
  blocker: ['M8 1.4a6.6 6.6 0 1 0 0 13.2A6.6 6.6 0 0 0 8 1.4zm0 1.6a5 5 0 0 1 5 5 5 5 0 0 1-5 5 5 5 0 0 1-5-5 5 5 0 0 1 5-5z', 'M4.3 7.2h7.4v1.6H4.3z'],
  finding: ['M7.1 1.6a5.1 5.1 0 1 0 3.05 9.2l3.15 3.15 1.15-1.15-3.15-3.15A5.1 5.1 0 0 0 7.1 1.6zm0 1.6a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7z'],
  question: [
    'M3.8 1.5H12.2A2.4 2.4 0 0 1 14.6 3.9V9.7A2.4 2.4 0 0 1 12.2 12.1H7.7L4.92 14.5A.8 .8 0 0 1 3.6 13.9V12.09A2.4 2.4 0 0 1 1.4 9.7V3.9A2.4 2.4 0 0 1 3.8 1.5zM3.8 3.1A.8 .8 0 0 0 3 3.9V9.7A.8 .8 0 0 0 3.8 10.5H4.4A.8 .8 0 0 1 5.2 11.3V12.15L6.88 10.7A.8 .8 0 0 1 7.4 10.5H12.2A.8 .8 0 0 0 13 9.7V3.9A.8 .8 0 0 0 12.2 3.1z',
    'M7.51 7.59C7.51 6.89 7.75 6.52 8.29 6.19C8.62 5.99 8.74 5.82 8.74 5.58C8.74 5.25 8.45 5.01 8.04 5.01S7.34 5.25 7.3 5.66H6.11C6.15 4.72 6.85 4.1 8.04 4.1S9.89 4.64 9.89 5.5C9.89 6.15 9.56 6.48 9.02 6.85C8.7 7.1 8.57 7.26 8.57 7.59V7.63zM7.42 8.82A.7 .7 0 1 1 8.82 8.82A.7 .7 0 0 1 7.42 8.82z',
  ],
  note: ['M4 1.6h8v12.8L8 11.4l-4 3z'],
});

// Card 2.49 (batch-1 R6 10A, call 17): the kind glyph as markup, for the kind chips of the hover card and menu C, whose
// views build from markup (as the menu's row glyphs). Filled with currentColor (the chip's ink) and aria-hidden: the
// chip's word stays its label.
export const kindGlyphMarkup = (kind, size = 12) => `<svg viewBox="0 0 16 16" width="${size}" height="${size}" fill="currentColor" aria-hidden="true" focusable="false">${KIND_GLYPHS[shownKind(kind)].map(d => `<path d="${d}"/>`).join('')}</svg>`;

// The kind glyph, coloured by side-card.css from data-severity (a tile) or left neutral (the Kind chip). An old pin
// with no kind shows Finding, and with no severity Major.
export function kindGlyph(kind, {severity = null, neutral = false, size = 16} = {}) {
  const shown = shownKind(kind);
  const glyph = element('span', 'pin-kind-glyph');
  glyph.dataset.kind = shown;
  if (!neutral) glyph.dataset.severity = severityKey(severity);
  const svg = svgElement('svg', {viewBox: '0 0 16 16', width: size, height: size, 'aria-hidden': 'true'});
  for (const d of KIND_GLYPHS[shown]) svg.append(svgElement('path', {d}));
  glyph.append(svg);
  return glyph;
}

// Card 2.46 (batch-1 G14 A, R3 9A): the opened issue's line under its title, "Raised from {name}" after a 12 px link glyph
// (the G14 still's own glyph), in --text-secondary, one line cut with "…" (side-card.css .pin-raised-from).
export const raisedFromLine = name => `Raised from ${name}`;
export const LINK_GLYPH = '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true" focusable="false">'
  + '<path d="M6.8 9.2a2.6 2.6 0 0 0 3.7 0l2.2-2.2a2.6 2.6 0 0 0-3.7-3.7l-.9.9"/><path d="M9.2 6.8a2.6 2.6 0 0 0-3.7 0L3.3 9a2.6 2.6 0 0 0 3.7 3.7l.9-.9"/></svg>';

// Small line glyphs for the card's controls (turn 4 1A set): back chevron, the Pin actions caret, See inside.
function controlGlyph(name) {
  const svg = svgElement('svg', {class: 'side-card-glyph', viewBox: '0 0 16 16', width: 16, height: 16, 'aria-hidden': 'true'});
  if (name === 'see-inside') {
    svg.append(svgElement('rect', {x: 1.8, y: 1.8, width: 12.4, height: 12.4, rx: 1.5, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.2, 'stroke-dasharray': '2 1.8'}),
      svgElement('circle', {cx: 8, cy: 8, r: 2.4, fill: 'currentColor'}));
  } else if (name === 'trash') {
    svg.append(svgElement('path', {d: 'M6.2 2.2h3.6l.5 1.3h2.9v1.4H2.8V3.5h2.9zM4 5.8h8l-.6 8H4.6zm2.2 1.4.2 5.2h1.1l-.1-5.2zm2.5 0-.1 5.2h1.1l.2-5.2z', fill: 'currentColor'}));
  } else {
    svg.append(svgElement('path', {d: name === 'caret' ? 'M4.5 10l3.5-3.5 3.5 3.5' : 'M10 4.5 6.5 8l3.5 3.5', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5,
      'stroke-linecap': 'round', 'stroke-linejoin': 'round'}));
  }
  return svg;
}

// Card UX5 (1C): the panel glyph, a 16 px rect with a vertical divider at two thirds, in the lab's stroke (not a token). The
// card head's glyph collapses the card, the rail's opens it; the rail's pin and the phone's Issues button use the row's pin.
export const PANEL_GLYPH = '<svg class="side-card-glyph" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="M10 3v10"/></svg>';
export const sideCardGlyph = name => name === 'panel' ? PANEL_GLYPH : glyph(name, 16);
// Fill every [data-side-glyph] slot (the head, the rail, the Issues button) once.
export function fillSideCardGlyphs(root = document) {
  root.querySelectorAll('[data-side-glyph]').forEach(slot => { slot.innerHTML = sideCardGlyph(slot.dataset.sideGlyph); });
}

// A picker with a placeholder that cannot be picked again: nothing is chosen at first (cards L1 and U4).
function fillPicker(select, placeholderText, values, labels) {
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = placeholderText;
  placeholder.disabled = true;
  placeholder.hidden = true;
  select.replaceChildren(placeholder, ...values.map(value => {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = labels[value];
    return option;
  }));
  select.value = '';
}

// A badge ("Hidden by cut", "Part hidden") and the re-find note, for a tile or the opened issue.
function stateMarks(state = {}) {
  const marks = [];
  if (state.marker) {
    const marker = element('span', 'tag pin-row-marker', state.marker);
    marker.dataset.marker = state.marker === PART_HIDDEN_MARKER ? 'part' : state.marker === USER_HIDDEN_MARKER ? 'hidden' : 'cut';
    marks.push(marker);
  }
  const note = state.note ? element('span', 'pin-row-note', state.note) : null;
  return {marker: marks[0] || null, note};
}

// One issue tile (card IT1, board it1-approved-R6), for the lab's list and for renderIssueList (card L12, port 2.9):
// `open` the opened issue's tile, `state` its badge and note (row 3), `raiserName` the name at the right, `spot` false for
// a fold tile (no spot on this file), `onOpen(id)` and `onDelete(id)`.
export function issueTile(pin, {open = false, state = {}, raiserName = '', spot = true, canDelete = true, onOpen = () => {}, onDelete = () => {}} = {}) {
  const row = element('div', 'pin-row pin-tile');
  row.setAttribute('role', 'listitem');
  row.dataset.pinId = pin.id;
  row.classList.toggle('s-selected', open);
  row.classList.toggle('is-marked', Boolean(state.marker));
  const kindWord = kindLabel(pin.kind).toLowerCase();
  const button = element('button', 'pin-row-open');
  button.type = 'button';
  button.setAttribute('aria-pressed', String(open));
  // IT1 item 8: the hover text and the accessible name keep the whole thing the tile shortens: the title, the
  // severity and kind, the full spot (feature number and part) and the raiser.
  // Card L12: a fold tile says no spot.
  const raisedBy = raiserName ? `, raised by ${raiserName}` : '';
  // Card L27 (R4-8A fix 1): `state.target`, the viewer's text with the re-found entity, where the tile has one.
  const whole = `${pin.title}, ${severityLabel(pin.severity)} ${kindWord} on ${state.target || targetText(pin)}${raisedBy}`;
  const said = spot ? whole : `${pin.title}, ${severityLabel(pin.severity)} ${kindWord}${raisedBy}`;
  button.title = said;
  // Row 1: the kind glyph in the severity colour (spanning rows 1 and 2), the title, two lines at most.
  const glyph = kindGlyph(pin.kind, {severity: pin.severity});
  glyph.setAttribute('role', 'img');
  glyph.setAttribute('aria-label', kindLabel(pin.kind));
  const text = element('span', 'pin-row-text');
  const name = element('strong', 'pin-row-title', pin.title);
  // Row 2 (IT1 item 3): one sentence, "Major question on a vertex", cut with an ellipsis before the raiser's name.
  const line = element('span', 'pin-row-line');
  const meta = element('span', 'pin-row-meta');
  const word = element('span', 'pin-row-severity', severityLabel(pin.severity));
  word.dataset.severity = severityKey(pin.severity);
  meta.append(word, ' ', element('span', 'pin-row-kind', kindWord));
  // Card L12 (39 R1A, Z1 amended): a fold tile has no spot, so row 2 stops at the kind ("Minor question").
  if (spot) meta.append(' on ', element('span', 'pin-row-target', featureWord(pin.anchor)));
  line.append(meta);
  if (raiserName) line.append(element('span', 'pin-row-raiser', raiserName));
  text.append(name, line);
  // Row 3, only when there is something: the Drawing chip (card AN1, I4), the badge and the re-find note.
  const {marker, note} = stateMarks(state);
  const tags = [hasDrawing(pin) ? drawingChip() : null, marker, note].filter(Boolean);
  if (tags.length) { const foot = element('span', 'pin-row-foot'); foot.append(...tags); text.append(foot); }
  // IT1 review M1: the accessible name replaces the tile's content, so it also says row 3 ("Drawing", "Hidden by
  // cut" or "Part hidden", the re-find note), which a sighted person sees as chips.
  const spoken = [hasDrawing(pin) ? 'Drawing' : null, state.marker || null, state.note || null].filter(Boolean);
  button.setAttribute('aria-label', [said, ...spoken].join(', '));
  button.append(glyph, text);
  button.addEventListener('click', () => onOpen(pin.id));
  // Delete (IT1 item 6): the trash at the top right of row 1, shown on hover or keyboard focus (side-card.css).
  const remove = element('button', 'btn btn-ghost pin-row-delete');
  remove.append(controlGlyph('trash'), element('span', 'sr-only', 'Delete'));
  remove.title = 'Delete';
  remove.type = 'button';
  remove.dataset.action = 'delete';
  remove.setAttribute('aria-label', `Delete issue: ${pin.title}`); // Card L15 (2.10a, R4-8A fix 6)
  remove.addEventListener('click', () => onDelete(pin.id));
  row.append(button);
  if (canDelete) row.append(remove);
  return row;
}

export function createCommentsPanel({root, onSave, onCancel, onOpen, onDelete, onSeverityChange = () => {}, onSeeInside = () => {}, onMoveSpot = () => {},
  onResetHead = () => {}, onBack = () => {}, onKindChange = () => {}, onTitleInput = () => {}, raiser = null, onRaiserChange = () => {},
  // Card 2.48 (R4 5A): Enter with a field missing puts saveReason()'s words on the lab's line.
  onMissing = () => {},
  // Card L43 (31.8A): whether this person may move a pin; the lab's own pins always can.
  canMove = () => true,
  canDelete = () => true,
  // Card 2.46: the callout a pin was raised from ({id, name}, or null: none, or deleted), and lighting it.
  raisedFrom = () => null, onRaisedFrom = () => {}}) {
  const panel = root.querySelector('#comments-settings');
  const form = root.querySelector('#pin-compose');
  const title = root.querySelector('#pin-title');
  const kind = root.querySelector('#pin-kind');
  const severity = root.querySelector('#pin-severity');
  const description = root.querySelector('#pin-description');
  const save = root.querySelector('#pin-save');
  const composeTarget = root.querySelector('#pin-compose-target');
  const list = root.querySelector('#pin-list');
  const detail = root.querySelector('#pin-detail');
  const storageNote = root.querySelector('#pin-storage-note');
  const heading = root.querySelector('#side-card-title');
  const count = root.querySelector('#side-card-count');
  const back = root.querySelector('#side-card-back');

  // Critical, Major and Minor only (card L1) and Blocker, Finding, Question or Note (card U4), nothing chosen at first.
  fillPicker(severity, CHOOSE_SEVERITY, PIN_SEVERITIES, SEVERITY_LABELS);
  fillPicker(kind, CHOOSE_KIND, PIN_KINDS, KIND_LABELS);
  const chosenSeverity = () => severityOf(severity.value);
  const chosenKind = () => kindOf(kind.value);

  // Save waits for a title, a kind ("Choose a kind"), then a severity ("Choose a severity"): one order everywhere, the
  // form's (the form, this reason, the notice line and the hint; U4 correction F2, reordered by card S1 with the form, 5A).
  const saveReason = () => !title.value.trim() ? 'Add a title to save the pin' : !chosenKind() ? CHOOSE_KIND : !chosenSeverity() ? CHOOSE_SEVERITY : '';
  const syncSave = () => { const reason = saveReason(); save.disabled = Boolean(reason); save.title = reason; };
  title.addEventListener('input', () => { syncSave(); onTitleInput(); });
  kind.addEventListener('change', () => { syncSave(); onKindChange(chosenKind()); });
  severity.addEventListener('change', () => { syncSave(); syncRaiser(); onSeverityChange(chosenSeverity()); });
  const fields = () => ({title: title.value, kind: chosenKind(), severity: chosenSeverity(), description: description.value});
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (saveReason()) { syncSave(); return; }
    onSave(fields());
  });
  // Card 2.48 (R1 10A, R4 5A): Enter saves as Save issue does. With a field missing nothing saves: saveReason()'s words go on
  // the lab's line (onMissing) and focus moves to the missing field (Kind and Severity: their menu buttons), since the
  // disabled Save button's title shows nowhere on Enter.
  const missingField = () => !title.value.trim() ? title : !chosenKind() ? root.querySelector('#pin-kind-button')
    : !chosenSeverity() ? root.querySelector('#pin-severity-button') : null;
  function trySave() {
    if (form.hidden) return false;
    const reason = saveReason();
    if (!reason) { onSave(fields()); return true; }
    syncSave();
    onMissing(reason);
    missingField()?.focus?.({preventScroll: true});
    return false;
  }
  root.querySelector('#pin-cancel').addEventListener('click', () => onCancel());
  back?.addEventListener('click', () => (typeof hostHead?.back === 'function' ? hostHead.back() : onBack()));

  // "Raised as" (card L1): the stand-in person whose initials new pins carry, a name kept in browser storage by `raiser`.
  // Initials only (card S1, DECISIONS "Six open calls" 4A): no face choice. The composer foot shows the placing head
  // (turn 4 1B-b, "Placing (composer foot)"): dashed, grey until a severity is picked, then that colour.
  const raiserName = root.querySelector('#pin-raiser-name');
  const raiserPreview = root.querySelector('#pin-raiser-preview');
  function syncRaiser() {
    if (!raiser || !raiserPreview) return;
    const {name} = raiser.setting;
    if (document.activeElement !== raiserName) raiserName.value = name;
    const person = raiser.raiser;
    const head = pinListHead('draft', person);
    const picked = chosenSeverity();
    if (picked) head.dataset.severity = picked;
    head.classList.add('is-placing');
    head.setAttribute('aria-label', `Raised as ${person.name}`);
    head.title = `New pins show ${person.name}'s initials`;
    raiserPreview.replaceChildren(head);
  }
  if (raiser && raiserName && raiserPreview) {
    raiserName.addEventListener('input', () => { raiser.set({name: raiserName.value}); syncRaiser(); onRaiserChange(raiser.raiser); });
    raiserName.addEventListener('change', () => { raiserName.value = raiser.setting.name; });
    syncRaiser();
  }
  syncSave();
  // Card 2.48 (R3 4A): Enter in the form's text fields (the title, the description and "Raised as") is trySave; in the
  // description Shift+Enter adds a line. The title's own submit (implicit submission) is replaced by this, so one Enter saves
  // once, and with a field missing it now says why. Kind, Severity, Cancel and Save keep their own Enter. Nothing happens
  // while an input method is composing (as gdt-bars.js), and a held Enter acts once.
  form.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const field = event.target;
    if (field === description ? event.shiftKey : field !== title && field !== raiserName) return;
    event.preventDefault();
    if (!event.repeat) trySave();
  });

  // What the card shows now. `face` follows from the compose box and the opened pin: the composer while a draft is open,
  // else the opened issue, else the list.
  let shown = {pins: [], openId: null, states: new Map(), seeInsideId: null, movingId: null, raiserOf: () => null};
  // Card L11 (port 2.8c, 32.3, 40.7A, 39 X1A): the host's head, when the host draws the card's body: its title, an
  // optional Back ("‹ Issues" while an issue or the New issue form is open) and the count chip (the bucket's tab count,
  // hidden at zero or null). The glyph, the rail and I stay the lab's. Null: the lab's own head, as on the lab page.
  let hostHead = null;
  // 2.8c review: the last count the host gave; Back passes null, and the rail keeps the bucket's number (D7).
  let lastHostCount = 0;
  function drawHostHead() {
    const title = String(hostHead.title ?? '').replace(/^‹\s*/, '');
    const withBack = typeof hostHead.back === 'function';
    if (back) {
      back.hidden = !withBack;
      const label = back.querySelector?.('span:last-of-type');
      if (label && label.textContent !== title) label.textContent = title;
    }
    if (heading) { heading.hidden = withBack; heading.textContent = title; }
    const chip = Number(hostHead.count) > 0 ? String(hostHead.count) : '';
    // The chip only on the list face (the lab's rule): never beside Back, even when the host passes a count.
    if (count) { count.hidden = withBack || !chip; count.textContent = chip; }
  }
  // Pin actions is a disclosure under the pinned row; it stays open while that pin's spot is being moved.
  let actionsOpenFor = null;
  // The issue opened last, so focus can return to its tile.
  let lastOpenId = null;
  const openPinOf = () => shown.openId ? shown.pins.find(pin => pin.id === shown.openId) || null : null;
  function syncFace() {
    const face = !form.hidden ? 'compose' : openPinOf() ? 'issue' : 'list';
    const previous = panel?.dataset.face;
    // Keyboard focus follows the face: from a tile into the opened issue's back control, and back to the list.
    const refocus = face !== previous && ((face === 'issue' && list.contains(document.activeElement)) ? 'back'
      : (face === 'list' && (detail.contains(document.activeElement) || document.activeElement === back)) ? 'list' : null);
    if (panel && previous !== face) panel.dataset.face = face;
    list.hidden = face !== 'list';
    detail.hidden = face !== 'issue';
    if (back) back.hidden = face !== 'issue';
    if (heading) { heading.hidden = face === 'issue'; heading.textContent = face === 'compose' ? 'New issue' : 'Issues'; }
    if (count) { count.hidden = face !== 'list' || !shown.pins.length; count.textContent = String(shown.pins.length); }
    if (hostHead) drawHostHead();
    if (refocus === 'back') back?.focus({preventScroll: true});
    if (refocus === 'list') {
      const row = [...list.querySelectorAll('.pin-row')].find(item => item.dataset.pinId === lastOpenId);
      (row || list).querySelector('.pin-row-open')?.focus({preventScroll: true});
    }
    // Card UX5: the rail and the phone's Issues button show the same count and the draft dot; they sync on this.
    root.dispatchEvent?.(new CustomEvent('sidecard:render', {detail: {count: hostHead ? (Number.isFinite(Number(hostHead.count ?? NaN)) ? Number(hostHead.count) : lastHostCount) : shown.pins.length, draft: !form.hidden || Boolean(shown.movingId) || Boolean(shown.hostDraft)}}));
    return face;
  }

  const actionButton = (label, action, {pressed = null, title: tip = '', glyph = null, className = 'btn btn-ghost'} = {}) => {
    const button = element('button', `${className} pin-row-action`);
    button.type = 'button';
    button.dataset.action = action;
    if (glyph) button.append(controlGlyph(glyph));
    button.append(element('span', 'btn-label', label));
    if (pressed !== null) button.setAttribute('aria-pressed', String(pressed));
    if (tip) button.title = tip;
    return button;
  };

  // The list: one tile per pin (card IT1, board it1-approved-R6; turn 3 3G-e; the app's tile rung).
  function renderTiles() {
    const {pins, openId, states, raiserOf} = shown;
    const focused = list.contains(document.activeElement) ? {id: document.activeElement.closest?.('.pin-row')?.dataset.pinId, action: document.activeElement.dataset.action} : null;
    if (!pins.length) {
      list.replaceChildren(element('p', 'pin-list-empty', shown.emptyText || LIST_EMPTY));
      return;
    }
    list.replaceChildren(...pins.map(pin => issueTile(pin, {open: pin.id === openId, state: states.get(pin.id) || {},
      // Card IT1 item 5: the raiser by name only (no head, no initials); a pin whose raiser has no name shows none.
      raiserName: String(raiserOf(pin)?.name || '').trim(), canDelete: canDelete(pin.id), onOpen, onDelete})));
    if (focused?.id) {
      const row = [...list.querySelectorAll('.pin-row')].find(item => item.dataset.pinId === focused.id);
      const control = focused.action ? row?.querySelector(`[data-action="${focused.action}"]`) : row?.querySelector('.pin-row-open');
      control?.focus({preventScroll: true});
    }
  }

  // The opened issue (turn 3 3A-a, 3I-b and 3I-c; follow-up "List, opened issue, composer").
  function renderDetail() {
    const pin = openPinOf();
    if (!pin) { detail.replaceChildren(); delete detail.dataset.pinId; actionsOpenFor = null; return; }
    const {states, seeInsideId, movingId, raiserOf} = shown;
    const focusedAction = detail.contains(document.activeElement) ? document.activeElement.dataset.action || null : null;
    if (actionsOpenFor && actionsOpenFor !== pin.id) actionsOpenFor = null;
    if (movingId === pin.id) actionsOpenFor = pin.id;
    // Card L43 (2.22 review): a pin that can no longer move (a live upsert: the issue closed, a role changed) closes its
    // Pin actions, so Move spot and Reset head never stay on screen.
    if (!canMove(pin.id) && actionsOpenFor === pin.id) actionsOpenFor = null;
    detail.dataset.pinId = pin.id;
    const person = raiserOf(pin);

    const head = element('div', 'pin-detail-head');
    const name = element('h2', 'pin-detail-title', pin.title);
    // Card 2.46 (batch-1 R2 6A, R3 9A, R4 8B, R4 10A, G14 A): "Raised from {name}" between the title and the chips; a
    // click, Enter or Space lights the callout as the Annotations list does. It follows the callout's name and goes with it.
    const from = pin.calloutId ? raisedFrom(pin) : null;
    let fromLine = null;
    if (from) {
      const words = raisedFromLine(from.name);
      fromLine = element('button', 'pin-raised-from');
      fromLine.type = 'button';
      fromLine.dataset.action = 'raised-from';
      fromLine.title = words;
      fromLine.innerHTML = LINK_GLYPH;
      fromLine.append(element('span', 'pin-raised-from-words', words));
      fromLine.addEventListener('click', () => onRaisedFrom(from.id));
    }
    const chips = element('div', 'pin-detail-chips');
    // Kind stays neutral, so it never reads as a severity; the severity chip wears its colour and the pin head.
    const kindChip = element('span', 'pin-chip pin-chip-kind');
    kindChip.dataset.kind = shownKind(pin.kind);
    kindChip.append(kindGlyph(pin.kind, {neutral: true, size: 12}), element('span', 'pin-chip-label', kindLabel(pin.kind)));
    const severityChip = element('span', 'pin-chip pin-chip-severity');
    severityChip.dataset.severity = severityKey(pin.severity);
    const badgeHead = pinListHead(pin.severity, person, BADGE_HEAD_PX);
    badgeHead.setAttribute('aria-hidden', 'true');
    severityChip.append(badgeHead, element('span', 'pin-chip-label', severityLabel(pin.severity)));
    chips.append(kindChip, severityChip);
    const {marker, note} = stateMarks(states.get(pin.id) || {});
    if (marker) chips.append(marker);
    head.append(name, ...(fromLine ? [fromLine] : []), chips);
    if (note) head.append(note);

    const body = element('div', 'pin-detail-body');
    const text = String(pin.description || '').trim();
    body.append(text ? element('p', 'pin-detail-description', text) : element('p', 'pin-detail-description is-empty', 'No description.'));

    const foot = element('div', 'pin-detail-foot');
    const row = element('div', 'pin-pinned-row');
    const where = element('span', 'pin-pinned-where');
    where.append(element('span', 'pin-pinned-label', 'Pinned on this model'), element('span', 'pin-pinned-target', states.get(pin.id)?.target || targetText(pin))); // L27: the re-found entity
    const inside = actionButton('See inside', 'see-inside', {pressed: seeInsideId === pin.id, glyph: 'see-inside', className: 'btn btn-secondary',
      title: 'Show the other parts see-through so this pin stands out'});
    inside.addEventListener('click', () => onSeeInside(pin.id));
    const actionsOpen = actionsOpenFor === pin.id;
    const toggle = element('button', 'btn btn-ghost pin-actions-toggle');
    toggle.type = 'button';
    toggle.dataset.action = 'pin-actions';
    toggle.setAttribute('aria-expanded', String(actionsOpen));
    toggle.setAttribute('aria-controls', 'pin-actions-menu');
    toggle.append(element('span', 'btn-label', 'Pin actions'), controlGlyph('caret'));
    toggle.addEventListener('click', () => { actionsOpenFor = actionsOpenFor === pin.id ? null : pin.id; renderDetail(); });
    // Card L43 (31.8A): a pin this person may not move has no Move spot or Reset head, so no Pin actions either.
    const movable = canMove(pin.id);
    row.append(pinListHead(pin.severity, person, LIST_HEAD_PX), where, inside, ...(movable ? [toggle] : []));
    const menu = element('div', 'pin-actions-menu');
    menu.id = 'pin-actions-menu';
    menu.setAttribute('role', 'group');
    menu.setAttribute('aria-label', 'Pin actions');
    menu.hidden = !actionsOpen || !movable;
    const move = actionButton('Move spot', 'move-spot', {pressed: movingId === pin.id, title: 'Pick a new spot for this pin on the model'});
    move.addEventListener('click', () => onMoveSpot(pin.id));
    const atRest = headAtRest(pin);
    const reset = actionButton('Reset head', 'reset-head', {title: atRest ? 'The head is at its rest position' : 'Put the head back at its rest position (or double-click it)'});
    reset.disabled = atRest;
    reset.addEventListener('click', () => onResetHead(pin.id));
    menu.append(move, reset);
    foot.append(menu, row);

    detail.replaceChildren(head, body, foot);
    if (focusedAction) [...detail.querySelectorAll('[data-action]')].find(item => item.dataset.action === focusedAction)?.focus({preventScroll: true});
  }

  function renderList(pins = [], {emptyText = undefined, openId = null, states = new Map(), seeInsideId = null, movingId = null, raiserOf = () => null, hostDraft = false} = {}) {
    if (shown.openId) lastOpenId = shown.openId;
    shown = {pins, emptyText, openId, states, seeInsideId, movingId, raiserOf, hostDraft};
    renderTiles();
    renderDetail();
    syncFace();
  }

  return {
    // Card L11: the host's head (null gives the head back to the lab).
    setHead(head) { hostHead = head && typeof head === 'object' ? {...head} : null; if (hostHead && Number.isFinite(Number(hostHead.count ?? NaN))) lastHostCount = Number(hostHead.count); if (!hostHead && back) { const label = back.querySelector?.('span:last-of-type'); if (label) label.textContent = 'Issues'; } syncFace(); },
    // A new draft starts with empty fields; moving a draft keeps what was typed and chosen.
    openCompose(draft, {fresh = true} = {}) {
      if (fresh) { title.value = ''; description.value = ''; kind.value = ''; severity.value = severityOf(draft?.severity) || ''; }
      composeTarget.textContent = draft ? `Pinned on ${targetText(draft)}` : '';
      form.hidden = false;
      syncSave();
      syncRaiser();
      syncFace();
    },
    closeCompose() { form.hidden = true; title.value = ''; description.value = ''; kind.value = ''; severity.value = ''; syncSave(); syncRaiser(); syncFace(); },
    // Typing goes to the title as soon as a draft opens (F2a correction 6), so letters never reach the shortcuts.
    focusTitle() { if (!form.hidden) { title.focus({preventScroll: true}); title.setSelectionRange?.(title.value.length, title.value.length); } },
    ownsFocus() { return form.contains(document.activeElement); },
    // Card 2.48: Enter over the viewer with the lab's form open (main.js enter-key.js); false when nothing saved.
    trySave,
    renderList,
    setStorageNote(show) { storageNote.hidden = !show; },
    get composeOpen() { return !form.hidden; },
    get severity() { return chosenSeverity(); },
    get kind() { return chosenKind(); },
    get titled() { return Boolean(title.value.trim()); },
    get face() { return panel?.dataset.face || 'list'; },
  };
}

// "Discard this pin draft?" (F2a ruling 2B): asked before another panel replaces Comments while a draft is open.
// Keep editing is the safe default (focused first, Escape and a click outside choose it).
export function createDiscardConfirm({root, backdrop, onDiscard, onKeep}) {
  const discard = root.querySelector('#pin-discard-confirm');
  const keep = root.querySelector('#pin-discard-keep');
  const heading = root.querySelector('#pin-discard-title');
  let open = false;
  const close = () => { open = false; root.hidden = true; backdrop.hidden = true; };
  discard.addEventListener('click', () => { if (!open) return; close(); onDiscard(); });
  keep.addEventListener('click', () => { if (!open) return; close(); onKeep(); });
  backdrop.addEventListener('pointerdown', event => { event.preventDefault(); if (!open) return; close(); onKeep(); });
  return {
    // The question names what would be lost: a pin draft, or a spot move in progress (card F2b change 7).
    show(question = 'Discard this pin draft?') {
      if (heading && heading.textContent !== question) heading.textContent = question;
      open = true; root.hidden = false; backdrop.hidden = false; keep.focus({preventScroll: true});
    },
    keep() { if (!open) return false; close(); onKeep(); return true; },
    dismiss() { close(); },
    get open() { return open; },
    // The notice line shows the question while it is open (card B1, tier 1).
    get question() { return open ? heading?.textContent || 'Discard this pin draft?' : null; },
  };
}
