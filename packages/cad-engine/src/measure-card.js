// Card U3: the compact Measure card (Claude Design turn 4 1J-a and 1F-a; DECISIONS "Measure card middle", 24 Sep 2026).
// It replaces the lab's result strip and keeps its element (#measurement-strip), so the frame's covers and the
// controller's show and hide rule stay as they were.
//   - A and B reference chips (x-ref-chip): solid A tab, ruled B cell, a clear ×, and armed for replace with the old
//     name struck through.
//   - The middle (card MX3a, below): the result tiles or one line, and the X, Y, Z row. No hero value and no "Kept 1 of 3".
//   - Copy, Keep and Clear (card UX2: the (i) is gone; Measure's menu opens from the pill's chevron).
// Card MX3a item 2 (DECISIONS "Measure card MX3": V1, C1, A1 split, 9A, 10B, 11A, Q1): several results are tiles in a
// two-column grid, in a fixed order, the first one chosen after each new pick; one result is one line with no tile. The
// chosen result is the one the tag, Copy, Keep and Save act on. The quiet line and its chooser stay sr-only (the harness
// reads and drives them).
// Card MX3a item 3 (X3 and the fold-ins): the X, Y, Z row is plain text, never pickable. A pair's deltas show while the
// Measure menu's X, Y, Z legs switch is on (the card's own switch is gone); a single vertex or point always shows its
// coordinates (they are its result). With three tiles the row takes the fourth cell; otherwise it sits under the tiles
// or the line. In Local coordinates the row reads the local values and the tiles drop "(world)" (9A).
// The model is pure (the tests drive it); createMeasureCard only writes what changed, with the plain DOM calls the
// controller's test DOM supports.
import {formatMeasurement} from './cad-state.js';
import {pinIcon, tagCaption, tagValue} from './measure-tag.js';
import {glyph} from './bottom-glyphs.js';
import {splitOccurrence} from './pin-model.js';
import {choiceButtonHtml, renderChoiceButton} from './measure-mode-menu.js';

// Results that read as an X, Y or Z on the card's row: a pair's signed deltas, or one vertex's (or point's) coordinates.
export const AXIS_RESULTS = Object.freeze({delta_x: 'X', delta_y: 'Y', delta_z: 'Z', x: 'X', y: 'Y', z: 'Z'});
export const isAxisResult = result => Object.hasOwn(AXIS_RESULTS, result?.id || '');

export const CHIP_PLACEHOLDERS = Object.freeze({A: 'Pick a vertex, edge or face', points: 'Pick a point', B: 'Pick B'});
// The empty chips' short hints where the card is narrow (510 or less: a phone up to about 526 px wide, where the card is
// the stage less 16; PL1: the phone runs to 760, and wider phones keep the full hint): the full hint stays the chip's name.
export const CHIP_SHORT = Object.freeze({A: 'Pick A', B: 'Pick B'});

// "Edge 3, Bracket" → {name: 'Edge 3', entity: '', part: 'Bracket', numbered: true};
// "On face, Face 2, Cover occurrence (1 of 2)" → {name: 'On face', entity: 'Face 2', part: 'Cover occurrence', numbered: false}.
// `numbered` (P1 visual check 2): the name is itself an entity number ("Vertex 6"), which never shrinks either; only a
// name that is a part alone may cut.
// The name reads the entity (or the snap kind), then the entity number, then the part in the quieter ink, never an
// internal path (1F-a, 1J-a "On face  Face 1  Bracket"). Card P1 (checkpoint 2 gap 3): the kind word and the entity number
// never shrink, only the part name does, and the occurrence ("(1 of 2)") moves to the chip's tooltip.
const ENTITY_NUMBER = /^(Vertex|Edge|Face) \d+$/;
export function chipParts(label) {
  const parts = String(label || '').split(/,\s*/).map(part => part.trim()).filter(Boolean);
  const entity = parts.length > 2 && ENTITY_NUMBER.test(parts[1]) ? parts[1] : '';
  const {name: part} = splitOccurrence(parts.slice(entity ? 2 : 1).join(' '));
  return {name: parts[0] || '', entity, part, numbered: ENTITY_NUMBER.test(parts[0] || '')};
}

// A value in the chosen units without its unit, for the small line ("X 20.00").
export function bareValue(result, units = 'mm', precision = 'auto') {
  const formatted = formatMeasurement(result, units, precision);
  const unit = formatted.unit || '';
  const text = formatted.text.replace(/\s+°$/, '°');
  return unit && text.endsWith(` ${unit}`) ? text.slice(0, -unit.length - 1) : text;
}

// Card MX3a item 2 (9A, 11A): the tiles' fixed order. A circular edge: Radius, Diameter, Circumference, Edge length; a
// cylindrical face: Radius, Diameter, Face area; a pair: Distance, then Centre, Axis or Vertex distance, then Angle. Any
// other kind keeps the service's order after these. Only the card sorts: History and Copy keep the service's ids.
export const TILE_ORDER = Object.freeze(['radius', 'diameter', 'circumference', 'length', 'area', 'minimum_distance', 'centre_distance', 'axis_distance',
  'vertex_distance', 'angle', 'analytic_angle']);
const rank = result => { const at = TILE_ORDER.indexOf(result?.id); return at < 0 ? TILE_ORDER.length : at; };
// The results in the card's order (a stable sort, so unknown kinds keep the service's order).
export const orderResults = (results = []) => (Array.isArray(results) ? results.filter(Boolean) : [])
  .map((result, index) => ({result, index})).sort((a, b) => rank(a.result) - rank(b.result) || a.index - b.index).map(item => item.result);
// The result chosen after a new answer (10B): the first tile, else the first result (a vertex's X).
export function firstResultId(results = []) {
  const ordered = orderResults(results);
  return (ordered.find(result => !isAxisResult(result)) || ordered[0])?.id ?? null;
}

// Pure. `slots` are A and B (null when empty), `labels` their pick names ("Edge 3, Bracket"), `results` the service's
// results, `selectedId` the chosen one. `point` says a single point pick (its X, Y, Z read "Point X").
// `localResults`: the service's local rows while Coordinates is Local (a vertex's x, y and z; a pair's deltaMm).
export function measureCardModel({slots = [null, null], labels = ['', ''], titles = [], armedSlot = null, pointPicks = false, results = [], selectedId = null,
  units = 'mm', precision = 'auto', coordinateMode = 'world', legsOn = false, point = false, keptId = null, localResults = [], mode = 'inspect',
  total = null} = {}) {
  const [a, b] = slots;
  const chips = ['A', 'B'].map((slot, index) => {
    const ref = index ? b : a;
    const {name, entity, part, numbered} = chipParts(labels[index]);
    // The tooltip's words: the pick with its occurrence when one is given (card P1), else the label.
    const full = titles[index] || labels[index];
    const armed = armedSlot === slot;
    const placeholder = slot === 'A' ? (pointPicks ? CHIP_PLACEHOLDERS.points : CHIP_PLACEHOLDERS.A) : CHIP_PLACEHOLDERS.B;
    return {slot, state: armed ? 'armed' : ref ? 'filled' : 'empty', name: ref ? name : '', entity: ref && !armed ? entity : '', part: ref && !armed ? part : '',
      old: armed && ref ? name : '',
      text: armed ? `Click the new ${slot}` : ref ? name : placeholder, title: armed ? (ref ? `Escape keeps ${full}` : `Click the model for ${slot}`)
        : ref ? `${slot}: ${full}. Click to replace it.` : slot === 'B' && !a ? 'Pick A first' : `${slot}: ${placeholder}`,
      label: ref ? full : '', numbered: Boolean(ref) && !armed && numbered,
      // Stack-top visual call 6: the pick's name ("Cut face 2", "Midpoint") is kept whole whenever a part name follows it;
      // the part name takes the ellipsis. A lone name (a component pick) may still shrink.
      whole: Boolean(ref) && !armed && (numbered || Boolean(part)), short: CHIP_SHORT[slot], clearable: Boolean(ref) && !armed, disabled: slot === 'B' && !a};
  });
  // Card MX3a item 8 (T4 with L4): a Total mode's card is its one line and the count or hint under it; no chips, tiles or
  // X, Y, Z row. `total`: {result (the service's total, or null before the first click), count}.
  if (isTotalMode(mode)) return totalModel({chips, mode, total, units, precision});
  const list = orderResults(results);
  const firstId = firstResultId(list);
  const selected = list.find(result => result.id === selectedId) || list.find(result => result.id === firstId) || null;
  // 9A: in Local coordinates the tiles drop "(world)"; the X, Y, Z row reads the local values instead.
  const captionOf = result => tagCaption(result, {point});
  // Card MX3a item 2: the tiles (V1, C1, A1 split). The caption drops the tag's R and Ø letters (11A: "Radius 5 mm"); the X,
  // Y, Z results are never tiles. Two or more results are tiles; one result is one line with no tile (Q1).
  const main = list.filter(result => !isAxisResult(result));
  const cell = result => ({id: result.id, caption: captionOf(result), value: tagValue(result, units, precision)});
  const tiles = main.length > 1 ? main.map(result => ({...cell(result), chosen: result.id === selected?.id})) : [];
  const one = main.length === 1 ? cell(main[0]) : null;
  const xyz = axisRow({slots, list, localResults, coordinateMode, legsOn, units, precision, cell: tiles.length === 3});
  // The screen-reader line (sr-only, kept for the harness): the chosen result as its tile reads it; a vertex or point reads
  // its three coordinates.
  const vertex = isVertexAnswer(slots, list);
  const line = !selected ? null : vertex ? {id: selected.id, caption: point ? 'Point' : 'Vertex', value: xyz?.label || ''} : cell(selected);
  // The compatibility chooser (sr-only, aria-hidden): every result, the X, Y, Z ones too, so a harness can still choose
  // one; a lab-only shim the port drops.
  const choices = list.length > 1 ? list.map(result => ({id: result.id, caption: captionOf(result), selected: result.id === selected?.id})) : [];
  return {chips, tiles, one, line, choices, axes: xyz ? xyz.items : [], axesLabel: xyz?.label || '', axesPlace: xyz?.place || null, vertex,
    mode: {id: mode, name: MODE_NAMES[mode] || MODE_NAMES.inspect}, head: true, total: null,
    legsOn: Boolean(legsOn), kept: keptId !== null && keptId !== undefined, canAct: Boolean(selected)};
}

// Card MX3a (14A): the modes keep their names. A total counts its edges or faces ("1 edge", "3 faces").
export const MODE_NAMES = Object.freeze({inspect: 'Inspect A/B', aggregate_length: 'Total edge length', aggregate_area: 'Total face area'});
export const isTotalMode = mode => mode === 'aggregate_length' || mode === 'aggregate_area';
export const totalCount = (mode, count) => `${count} ${mode === 'aggregate_area' ? count === 1 ? 'face' : 'faces' : count === 1 ? 'edge' : 'edges'}`;

export const TOTAL_HINTS = Object.freeze({aggregate_length: 'Click edges to add them to the total.', aggregate_area: 'Click faces to add them to the total.'});

function totalModel({chips, mode, total, units, precision}) {
  const name = MODE_NAMES[mode];
  const result = total?.result || null;
  const count = result ? total.count || 0 : 0;
  // Before the first click the total reads 0 in the mode's unit ("0 mm", "0 mm²").
  const value = formatMeasurement(result || {value: 0, unit: mode === 'aggregate_area' ? 'mm2' : 'mm'}, units, precision).text;
  return {chips, tiles: [], one: null, line: {id: mode, caption: name, value}, choices: [], axes: [], axesLabel: '', axesPlace: null, vertex: false,
    mode: {id: mode, name}, head: false, total: {caption: name, value, sub: count ? totalCount(mode, count) : TOTAL_HINTS[mode], removable: count > 0},
    legsOn: false, kept: false, canAct: Boolean(result)};
}

const VERTEX_IDS = ['x', 'y', 'z'];
const DELTA_IDS = ['delta_x', 'delta_y', 'delta_z'];
// One vertex or point picked and answered with its X, Y and Z (and nothing else to tile).
export function isVertexAnswer(slots = [], results = []) {
  const [a, b] = slots;
  const list = Array.isArray(results) ? results.filter(Boolean) : [];
  return Boolean(a) && !b && VERTEX_IDS.every(id => list.some(result => result.id === id)) && list.every(isAxisResult);
}

// The X, Y, Z row (item 3), or null: `items` [{axis, value}], `label` ("X 27.7, Y 23.08, Z 0 mm") and `place` ('cell', the
// fourth tile cell, or 'row', its own row). A vertex always; a pair only while the legs switch is on.
export function axisRow({slots = [], list = [], localResults = [], coordinateMode = 'world', legsOn = false, units = 'mm', precision = 'auto', cell = false} = {}) {
  const [a, b] = slots;
  const vertex = isVertexAnswer(slots, list);
  const pair = Boolean(a && b);
  if (!vertex && !(pair && legsOn)) return null;
  const local = coordinateMode === 'local';
  const rows = Array.isArray(localResults) ? localResults.filter(Boolean) : [];
  let values;
  if (vertex) values = VERTEX_IDS.map(id => (local ? rows : list).find(result => result.id === id)?.value);
  else if (local) values = rows.find(row => row.id === 'minimum_distance' && Array.isArray(row.deltaMm))?.deltaMm || rows.find(row => Array.isArray(row.deltaMm))?.deltaMm || [];
  else values = DELTA_IDS.map(id => list.find(result => result.id === id)?.value);
  if (!Array.isArray(values) || values.length !== 3 || !values.every(value => typeof value === 'number' && Number.isFinite(value))) return null;
  const items = values.map((value, index) => ({axis: 'XYZ'[index], value: bareValue({value, unit: 'mm'}, units, precision)}));
  const unit = formatMeasurement({value: 0, unit: 'mm'}, units, precision).unit || '';
  return {items, label: `${items.map(item => `${item.axis} ${item.value}`).join(', ')} ${unit}`.trim(), place: cell ? 'cell' : 'row'};
}

// ---------------------------------------------------------------------------------------------------------------
// DOM
// ---------------------------------------------------------------------------------------------------------------

const setText = (node, text) => { if (node && node.textContent !== text) node.textContent = text; };
const setHidden = (node, hidden) => { if (node && node.hidden !== hidden) node.hidden = hidden; };
const setAttr = (node, name, value) => { if (node && node.getAttribute?.(name) !== value) node.setAttribute(name, value); };

// `on`: armSlot(slot), removeSlot(slot), select(id), keep(), removeLast().
export function createMeasureCard({doc = globalThis.document, on = {}} = {}) {
  const q = selector => doc.querySelector(selector);
  const chipNodes = Object.fromEntries(['A', 'B'].map(slot => {
    const key = slot.toLowerCase();
    return [slot, {wrap: q(`#measure-card-chip-${key}`), main: q(`#measure-card-${key}`), old: q(`#measure-card-${key}-old`), name: q(`#measure-card-${key}-name`), short: q(`#measure-card-${key}-short`),
      entity: q(`#measure-card-${key}-entity`), part: q(`#measure-card-${key}-part`), clear: q(`#measure-card-clear-${key}`)}];
  }));
  const line = q('#measure-card-line');
  const caption = q('#measure-card-caption');
  const choice = q('#measure-card-choice');
  const value = q('#measure-card-value');
  const tilesHost = q('#measure-card-tiles');
  const cardNode = q('#measurement-strip');
  const head = q('.measure-card-head');
  const totalRow = q('#measure-card-total');
  const totalCaption = q('#measure-card-total-caption');
  const totalValue = q('#measure-card-total-value');
  const totalSub = q('#measure-card-total-count');
  const removeLast = q('#measure-card-remove-last');
  const oneRow = q('#measure-card-one');
  const oneCaption = q('#measure-card-one-caption');
  const oneValue = q('#measure-card-one-value');
  const status = q('#measure-card-status');
  const axesRow = q('#measure-card-axes');
  const axesHost = q('#measurement-results');
  const keep = q('#measure-card-keep');
  const copy = q('#copy-measurement');
  const modeButton = q('#measure-card-mode');
  let model = null;
  let axesKey = '';
  let choicesKey = '';
  let tilesKey = '';
  let keptDrawn = null;

  // Glyphs, once (the test DOM ignores innerHTML).
  for (const slot of ['A', 'B']) {
    const clear = chipNodes[slot].clear;
    if (clear && !clear.innerHTML) clear.innerHTML = glyph('close', 12);
    clear?.addEventListener('click', event => { event?.stopPropagation?.(); on.removeSlot?.(slot); });
    chipNodes[slot].main?.addEventListener('click', () => on.armSlot?.(slot));
  }
  // Marked data-u3-glyph, not data-glyph: card U1's row fills every [data-glyph] with its own set.
  if (copy && !copy.dataset.u3Glyph) { copy.dataset.u3Glyph = 'copy'; copy.innerHTML = `${glyph('copy')}<span>Copy</span>`; }
  // Card MX3a item 5 (M4): the Measure glyph, the mode's name and an up chevron; main.js wires its menu.
  if (modeButton && !modeButton.dataset.u3Glyph) { modeButton.dataset.u3Glyph = 'mode'; modeButton.innerHTML = choiceButtonHtml({measureGlyph: true, up: true}); }
  choice?.addEventListener('change', event => on.select?.(event.target.value));
  keep?.addEventListener('click', () => on.keep?.());
  removeLast?.addEventListener('click', () => on.removeLast?.());

  function renderChips(chips) {
    for (const chip of chips) {
      const nodes = chipNodes[chip.slot];
      if (!nodes.wrap) continue;
      if (nodes.wrap.dataset.state !== chip.state) nodes.wrap.dataset.state = chip.state;
      setText(nodes.old, chip.old);
      setHidden(nodes.old, !chip.old);
      setText(nodes.name, chip.text);
      // An entity number as the name keeps its width, as the number after a kind word does (P1 visual check 2).
      if (nodes.name && (nodes.name.dataset.numbered === 'true') !== Boolean(chip.numbered)) nodes.name.dataset.numbered = String(Boolean(chip.numbered));
      if (nodes.name && (nodes.name.dataset.whole === 'true') !== Boolean(chip.whole)) nodes.name.dataset.whole = String(Boolean(chip.whole));
      setText(nodes.short, chip.short);
      setText(nodes.entity, chip.entity);
      setHidden(nodes.entity, !chip.entity);
      setText(nodes.part, chip.part);
      setHidden(nodes.part, !chip.part);
      setHidden(nodes.clear, !chip.clearable);
      if (nodes.main) {
        // Card UX2: the chip's tooltip goes through the shared helper (tooltip.js), above the card.
        if ((nodes.main.dataset.tip || '') !== (chip.title || '')) { nodes.main.dataset.tip = chip.title || ''; nodes.main.dataset.tipPos = 'above'; }
        if (nodes.main.disabled !== chip.disabled) nodes.main.disabled = chip.disabled;
        setAttr(nodes.main, 'aria-pressed', String(chip.state === 'armed'));
        // The whole pick, occurrence and all, as the tooltip says it.
        setAttr(nodes.main, 'aria-label', `${chip.slot}: ${chip.state === 'armed' ? chip.text : chip.name ? chip.label : chip.text}`);
      }
      setAttr(nodes.clear, 'aria-label', `Clear ${chip.slot}`);
    }
  }

  // The sr-only line and chooser (card MX3a item 2): the chosen result for screen readers and the harness, the chooser
  // synced both ways with the tiles.
  function renderLine(next) {
    setHidden(line, !next.line);
    if (!next.line) return;
    const chooser = next.choices.length > 1;
    const key = JSON.stringify(next.choices.map(item => [item.id, item.caption]));
    if (chooser && key !== choicesKey && choice) {
      choicesKey = key;
      choice.replaceChildren(...next.choices.map(item => {
        const option = doc.createElement('option');
        option.value = item.id;
        option.textContent = item.caption;
        return option;
      }));
    }
    if (chooser && choice && choice.value !== next.line.id) choice.value = next.line.id;
    setHidden(choice, !chooser);
    setText(caption, next.line.caption);
    setText(value, next.line.value);
    setAttr(line, 'aria-label', `${next.line.caption} ${next.line.value}`);
  }

  // The tiles (V1, C1, A1 split): buttons in a two-column grid, the chosen one pressed; a click chooses it.
  // Review M1: the tiles are rebuilt only when the results change (ids, captions, values); a choice only moves the chosen
  // look (is-chosen, aria-pressed) on the same buttons, so a tile keeps keyboard focus. A rebuild gives focus back to the
  // tile of the same result.
  let tileNodes = [];
  function renderTiles(next) {
    setHidden(tilesHost, next.tiles.length === 0);
    if (!tilesHost) return;
    const key = JSON.stringify(next.tiles.map(item => [item.id, item.caption, item.value]));
    if (key !== tilesKey) {
      tilesKey = key;
      const focused = tileNodes.find(tile => tile === doc.activeElement)?.dataset.resultId ?? null;
      tileNodes = next.tiles.map(item => {
        const tile = doc.createElement('button');
        tile.type = 'button';
        tile.className = 'measure-card-tile';
        tile.dataset.resultId = item.id;
        const words = doc.createElement('span');
        words.className = 'measure-card-tile-caption';
        words.textContent = item.caption;
        const number = doc.createElement('span');
        number.className = 'measure-card-tile-value';
        number.textContent = item.value;
        tile.append(words, number);
        tile.addEventListener('click', () => on.select?.(item.id));
        return tile;
      });
      tilesHost.replaceChildren(...tileNodes);
      if (focused !== null) tileNodes.find(tile => tile.dataset.resultId === focused)?.focus?.({preventScroll: true});
    }
    next.tiles.forEach((item, index) => {
      const tile = tileNodes[index];
      if (!tile) return;
      if (tile.classList) tile.classList.toggle('is-chosen', item.chosen);
      else tile.className = `measure-card-tile${item.chosen ? ' is-chosen' : ''}`;
      setAttr(tile, 'aria-pressed', String(item.chosen));
    });
  }

  // A Total mode (item 8, T4 with L4): the chips hide; the caption and the total on one line, and under it the hint, or
  // the count with Remove last.
  function renderTotal(next) {
    setHidden(head, !next.head);
    setHidden(totalRow, !next.total);
    if (!next.total) return;
    setText(totalCaption, next.total.caption);
    setText(totalValue, next.total.value);
    setText(totalSub, next.total.sub);
    // Review m2: the last Remove last hides its own button; focus moves to the card's Mode button, not to the page.
    const refocus = !next.total.removable && removeLast && doc.activeElement === removeLast;
    setHidden(removeLast, !next.total.removable);
    if (refocus) modeButton?.focus?.({preventScroll: true});
  }

  // One result, no tile (Q1): the caption and the value on one line, the Total line's type.
  function renderOne(next) {
    setHidden(oneRow, !next.one);
    if (!next.one) return;
    setText(oneCaption, next.one.caption);
    setText(oneValue, next.one.value);
  }

  // The X, Y, Z row (item 3): plain spans (the harness reads .measure-card-axis), each axis letter in its axis colour, one
  // aria-label for the whole row. In the fourth cell of three tiles it moves into the grid; else it sits under the middle.
  // MX3a follow-up (wave 7 final visual finding 3, coordinator call): values are never cut or run over the card's padding.
  // When the row does not fit the fourth cell it goes on its own row under the tiles (the two-result layout, starting
  // under the caption); the fit is checked again whenever the tiles' width changes (the card narrows or widens).
  let axesWantCell = false;
  function placeAxes(cell) {
    if (!axesRow) return;
    if (axesRow.classList && axesRow.classList.contains('is-cell') !== cell) axesRow.classList.toggle('is-cell', cell);
    if (cell && tilesHost && axesRow.parentElement !== tilesHost) tilesHost.append(axesRow);
    // Its own row: the middle's last child, its place in the page (after the one-result line).
    else if (!cell && oneRow?.parentElement && axesRow.parentElement !== oneRow.parentElement) oneRow.parentElement.append(axesRow);
  }
  // Whether the row's content fits the room the fourth cell gives it (its box less its padding). Without layout (the
  // test DOM) it fits.
  function axesFitCell() {
    const need = axesHost?.scrollWidth, box = axesRow?.clientWidth;
    if (!Number.isFinite(need) || !Number.isFinite(box) || box <= 0) return true;
    const style = doc.defaultView?.getComputedStyle?.(axesRow);
    const room = box - (parseFloat(style?.paddingLeft) || 0) - (parseFloat(style?.paddingRight) || 0);
    return need <= room + 0.5;
  }
  function fitAxes() {
    if (!axesRow || axesRow.hidden) return;
    placeAxes(axesWantCell);
    if (axesWantCell && !axesFitCell()) placeAxes(false);
  }
  if (tilesHost && typeof doc.defaultView?.ResizeObserver === 'function') {
    let width = null;
    // W7FIX3 review m2: the X, Y, Z row moves on the next frame, never inside the observer: the move changes the Measure
    // card's height (#measurement-strip), which other observers watch (a ResizeObserver loop otherwise).
    let queued = 0;
    const frame = doc.defaultView.requestAnimationFrame?.bind(doc.defaultView);
    new doc.defaultView.ResizeObserver(entries => {
      const next = Math.round(entries.at(-1)?.contentRect?.width ?? 0);
      if (next === width) return;
      width = next;
      if (!frame) { if (axesWantCell) fitAxes(); return; }
      if (!queued) queued = frame(() => { queued = 0; if (axesWantCell) fitAxes(); });
    }).observe(tilesHost);
  }
  function renderAxes(next) {
    setHidden(axesRow, next.axes.length === 0);
    axesWantCell = next.axesPlace === 'cell';
    setAttr(axesRow, 'aria-label', next.axesLabel);
    const key = JSON.stringify(next.axes);
    if (key !== axesKey && axesHost) {
      axesKey = key;
      axesHost.replaceChildren(...next.axes.map(item => {
        const span = doc.createElement('span');
        span.className = 'measure-card-axis';
        span.dataset.axis = item.axis;
        const axis = doc.createElement('span');
        axis.className = 'measure-card-axis-name';
        axis.textContent = item.axis;
        const number = doc.createElement('span');
        number.textContent = item.value;
        span.append(axis, number);
        return span;
      }));
    }
    // After the values are in: place it, then measure (a longer value can push it out of the cell).
    if (next.axes.length === 0) placeAxes(axesWantCell);
    else fitAxes();
  }

  function renderActions(next) {
    renderChoiceButton(modeButton, {name: next.mode.name, label: `Mode: ${next.mode.name}`});
    // Item 10: the phone card's container query reads the mode (a total's longer name stops fitting sooner).
    if (cardNode?.dataset && cardNode.dataset.mode !== next.mode.id) cardNode.dataset.mode = next.mode.id;
    if (copy && copy.disabled !== !next.canAct) copy.disabled = !next.canAct;
    if (keep) {
      if (keep.disabled !== !next.canAct) keep.disabled = !next.canAct;
      if (keptDrawn !== next.kept) {
        keptDrawn = next.kept;
        keep.setAttribute('aria-pressed', String(next.kept));
        keep.innerHTML = `${pinIcon(next.kept)}<span>${next.kept ? 'Kept' : 'Keep'}</span>`;
        keep.dataset.tip = next.kept ? 'Stop keeping' : 'Keep on the model';
        // Card 2.54: K runs Keep (both ways), so both tips carry it.
        keep.dataset.tipKeys = 'K';
        keep.dataset.tipPos = 'above';
      }
    }
  }

  return {
    render(next) {
      model = next;
      renderChips(next.chips);
      renderLine(next);
      renderTiles(next);
      renderOne(next);
      renderTotal(next);
      renderAxes(next);
      renderActions(next);
    },
    // The quiet line while the service reads the picks, or empty.
    setStatus(text = '') { setText(status, text); setHidden(status, !text); },
    get model() { return model; },
  };
}
