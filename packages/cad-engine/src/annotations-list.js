import {copyText, featureText, frameRowText, normalizeGdt, TYPE_GLYPHS, TYPE_LABELS, valueParts} from './annotation-model.js';
import {PART_HIDDEN_MARKER} from './pin-model.js';
import {glyph as rowGlyph} from './row-glyphs.js';
import {NO_EDIT_RIGHTS} from './annotate-menu.js';

export {NO_EDIT_RIGHTS};

// Card GT1a build 10: the Annotations list window (#annotations-panel). Stage 1 holds its pure model: the groups GD&T,
// Datums and Callouts with their counts, and each row's tile, title and feature line. The window itself (the panel, its
// pushpin dock, the phone sheet, turning the model to an item) joins it with the shared-file work.

export const LIST_EMPTY = 'None yet';
export const LIST_GROUPS = Object.freeze([
  Object.freeze({key: 'gdt', label: 'GD&T', types: Object.freeze(['gdt'])}),
  Object.freeze({key: 'datums', label: 'Datums', types: Object.freeze(['datum'])}),
  Object.freeze({key: 'callouts', label: 'Callouts', types: Object.freeze(['text', 'finish', 'weld'])}),
]);
// Callouts other than a frame or a datum name their type before the feature ("Text, Face 4, Base plate").
const CALLOUT_TYPES = new Set(['text', 'finish', 'weld']);

// A row's title as parts for the drawn glyphs: a frame's value line ("⌀ 0.10 Ⓜ | A | B", row 1), else plain text.
function titleParts(record, units) {
  if (record.type !== 'gdt') return [{text: listTitle(record, {units})}];
  const row = normalizeGdt(record.gdt)?.rows[0];
  if (!row) return [];
  const datums = row.datums.filter(Boolean);
  return [...valueParts(row, units), ...(datums.length ? [{text: datums.map(cell => ` | ${cell}`).join('')}] : [])];
}
// A row's title as one line (its accessible name): the frame's row 1 without its symbol, "Datum A", the text.
export function listTitle(record, {units = 'mm'} = {}) {
  if (record?.type === 'gdt') { const row = normalizeGdt(record.gdt)?.rows[0]; return row ? frameRowText(row, '', units) : ''; }
  return copyText(record, {units});
}
// The 28 x 24 tile: the characteristic's glyph, the datum letter, or the type's glyph.
export function listTile(record) {
  if (record?.type === 'gdt') return {glyph: normalizeGdt(record.gdt)?.rows[0]?.sym || TYPE_GLYPHS.gdt};
  if (record?.type === 'datum') return {letter: record.datum?.letter || ''};
  return {glyph: TYPE_GLYPHS[record?.type] || TYPE_GLYPHS.text};
}
export function listFeature(record) {
  const feature = featureText(record);
  return CALLOUT_TYPES.has(record?.type) ? `${TYPE_LABELS[record.type]}, ${feature}` : feature;
}
// Wave 7 visual check, Minor 8: an item whose anchor part is hidden hides with it on the model (as a pin does); its row stays
// and carries the Issues list's badge, "Part hidden". `partHidden(record)` says so (main.js reads the parts' visibility).
export function listRow(record, {units = 'mm', litId = null, partHidden = null} = {}) {
  return {id: record.id, type: record.type, tile: listTile(record), title: listTitle(record, {units}), titleParts: titleParts(record, units),
    feature: listFeature(record), lit: record.id === litId, marker: partHidden?.(record) ? PART_HIDDEN_MARKER : null};
}
// Card 01a (KYU-275, 6A): the Drawings group after Callouts, one tile per pin with drawings, in the pins' order: the pen,
// the issue title, "N drawings · raiser". Shown only while some pin has drawings (never "None yet").
export const DRAWINGS_GROUP = Object.freeze({key: 'drawings', label: 'Drawings'});
export const PIN_ROW_PREFIX = 'pin:';
export const drawingsSub = (count, raiser) => `${count} drawing${count === 1 ? '' : 's'}${raiser ? ` · ${raiser}` : ''}`;
// `pins` [{id, title, count, raiser}] (main.js: the pins with strokes, the raiser's name).
export function drawingsRow(pin) {
  return {id: `${PIN_ROW_PREFIX}${pin.id}`, pinId: pin.id, type: 'drawings', tile: {glyph: 'pen', row: true}, title: pin.title || '', titleParts: [{text: pin.title || ''}],
    feature: drawingsSub(pin.count, pin.raiser), lit: false, marker: null};
}
// The groups in order, each with its count and rows in the store's order; an empty group shows "None yet".
export function listModel(records = [], options = {}) {
  const groups = LIST_GROUPS.map(group => {
    const rows = records.filter(record => group.types.includes(record?.type)).map(record => listRow(record, options));
    return {key: group.key, label: group.label, count: rows.length, rows, empty: rows.length ? null : LIST_EMPTY};
  });
  const drawn = (options.drawings || []).filter(pin => pin?.id && pin.count > 0).map(drawingsRow);
  return drawn.length ? [...groups, {key: DRAWINGS_GROUP.key, label: DRAWINGS_GROUP.label, count: drawn.length, rows: drawn, empty: null}] : groups;
}

// ---------------------------------------------------------------------------------------------------------------
// The window (#annotations-panel): row.js opens and docks it (the list icon, ⇧G, the dropdown's Show list); this draws
// its scrolling body. A row click turns the model to the item and lights it (gdt-controller.js light).
// ---------------------------------------------------------------------------------------------------------------

const esc = value => String(value ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Card 01a (KYU-275, 1A): each row sits in a tile with its Edit (pen) and Delete (bin) buttons beside it, never inside
// it (no button in a button), always shown; without the right to edit the file they are greyed with the reason.
export const LIST_ACTS = Object.freeze({edit: 'Edit', delete: 'Delete'});
export function listHTML(groups, {glyph, canEdit = true}) {
  const tile = row => row.tile.letter !== undefined ? `<span class="gt-lsym is-letter">${esc(row.tile.letter)}</span>`
    : `<span class="gt-lsym">${row.tile.row ? rowGlyph(row.tile.glyph, 16) : glyph(row.tile.glyph, 16)}</span>`;
  const title = row => row.titleParts.map(part => part.glyph ? glyph(part.glyph, part.glyph === 'modST' ? 12 : 13) : esc(part.text)).join('') || esc(row.title);
  // Card 01b (KYU-275): each act's name says which row it acts on ("Edit Datum A"); its visible tooltip stays "Edit".
  const act = (row, kind, name) => `<button class="gt-lact" type="button" data-annotation-act="${kind}" data-annotation-id="${esc(row.id)}" aria-label="${esc(row.title ? `${name} ${row.title}` : name)}"`
    + `${canEdit ? '' : ' aria-disabled="true"'} data-tip="${esc(canEdit ? name : NO_EDIT_RIGHTS)}">${rowGlyph(kind === 'edit' ? 'pen' : 'bin', 16)}</button>`;
  return groups.map(group => `<div class="gt-lgh" role="heading" aria-level="3">${esc(group.label)}<span>${group.count}</span></div>`
    + (group.rows.length ? group.rows.map(row => `<div class="gt-ltile${row.lit ? ' on' : ''}"><button class="gt-lrow${row.lit ? ' on' : ''}" type="button" data-annotation-row="${esc(row.id)}" aria-pressed="${row.lit}" aria-label="${esc(`${row.title}, ${row.feature}${row.marker ? `, ${row.marker}` : ''}`)}">`
      + `${tile(row)}<span class="gt-lt"><span class="gt-ltitle">${title(row)}</span><span class="gt-ls">${esc(row.feature)}</span></span>`
      + `${row.marker ? `<span class="gt-lmark" data-marker="part">${esc(row.marker)}</span>` : ''}</button>`
      + `<span class="gt-lacts">${act(row, 'edit', LIST_ACTS.edit)}${act(row, 'delete', LIST_ACTS.delete)}</span></div>`).join('')
      : `<p class="gt-lnone">${LIST_EMPTY}</p>`)).join('');
}

// `onRow(id)`; card 01a: `onEdit(id)`, `onDelete(id)`. A Drawings tile's id is "pin:<pin id>". An act's click wins over
// the row's (it is checked first); a greyed act does nothing.
export function createAnnotationsList({body, glyph, onRow = () => {}, onEdit = () => {}, onDelete = () => {}}) {
  let key = '';
  body.addEventListener('click', event => {
    const act = event.target.closest?.('[data-annotation-act]');
    if (act) {
      if (act.getAttribute('aria-disabled') === 'true') return;
      (act.dataset.annotationAct === 'edit' ? onEdit : onDelete)(act.dataset.annotationId);
      return;
    }
    const row = event.target.closest?.('[data-annotation-row]');
    if (row) onRow(row.dataset.annotationRow);
  });
  return {
    render(records, options = {}) {
      const html = listHTML(listModel(records, options), {glyph, canEdit: options.canEdit !== false});
      if (html === key) return;
      key = html;
      body.innerHTML = html;
    },
  };
}
