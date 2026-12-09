// Card GT1a build 6 and 9: the GT1 bars in AN1's #bars-slot (GB1, E2, G3): one bar per frame row (row 2 stacked above row
// 1), the datum bar and the text bar, with their menus (the symbol menu, the modifiers menu, the datum menu, the letter
// menu, Style, Text size and Leader). Each opens upward, centred on its cell, shifted inward at the stage's edges, one at a
// time on K1's close layer (gdt-controller.js holds the layer). Done then Cancel, Cancel lighter (3A). Tooltips are names
// only, with the approved explanation for ⌀ (card item 5, "Tooltips approved (A)").
//
// Every bar carries data-escape-cancels-draft: Escape typed in its fields cancels the bar (card item 9), as the pin form.
// The markup keeps the focused field and its caret across a redraw, so typing updates the preview, the warning line and
// Done in place. Narrower than the bottom slot (AN1's fold rule, 6643c69), a bar goes compact: the separators tighten, the
// text field narrows and a frame's + Row moves into a More menu at the bar's end.
import {viewerTimers} from './lifecycle.js';
import {FINISH_TYPES, glyph as gdtGlyph, LAY_ROWS, symbolGroups, symbolInfo, WELD_GROUPS, weldName} from './gdt-glyphs.js';
import {glyph as rowGlyph} from './row-glyphs.js';
import {CONTOURS, DATUM_CELLS, DATUM_END_HEADER, DATUM_END_ROWS, datumEndOf, EDIT_DIM_OPACITY, FINISH_PARAM_NAMES, finishParamsFor, FINISH_UNIT_TEXT, freeDatumLetters, MAX_FINISH_LINES, MAX_FRAME_ROWS, PROCESSES, PROFILE_SYMBOLS, rowDimmed,
  rowSymbolLocked, TAILS, TEXT_COUNTER_FROM, TEXT_MAX, TEXT_SIZE_PX, validRoughness, validValue, WELD_FIELD_LABELS, WELD_FIELDS, WELD_FINISHES, weldKind, weldOther} from './annotation-model.js';
import {binButtonHTML, doneButtonHTML, menuShift, uncoveredBox} from './annotate-bar.js';
import {bindPopKeys} from './menu-keys.js';

const esc = value => String(value ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const SEP = '<span class="xa-tsep" aria-hidden="true"></span>';
const tip = text => `data-tip="${esc(text)}" data-tip-pos="above"`;
const chevron = up => `<span class="disclosure ${up ? 'is-up' : 'is-down'}" aria-hidden="true">${rowGlyph('chev', 12)}</span>`;
const g = (name, size = 18) => gdtGlyph(name, size);

// The words (TX1 judges them all).
export const BAR_COPY = Object.freeze({
  done: 'Done', cancel: 'Cancel', delete: 'Delete', row: 'Row', addRow: 'Row', removeRow: 'Remove row', symbol: 'Symbol', tolerance: 'Tolerance', modifiers: 'Modifiers',
  diameter: 'Diameter zone (cylindrical tolerance)', datums: ['Primary datum', 'Secondary datum', 'Tertiary datum'], placeholder: '0.00',
  materialCondition: 'Material condition', zone: 'Zone', other: 'Other', projected: 'Projected', projectedHeight: 'Projected zone height', unequal: 'Unequal',
  profileOnly: 'Profile only', freeState: 'Free state', tangentPlane: 'Tangent plane', statistical: 'Statistical', datumsOnModel: 'Datums on this model',
  none: 'None', type: 'Type', commonDatum: 'Common datum', commonPlaceholder: 'A-B', commonNote: 'common datum', datumModifier: 'Datum modifier',
  newDatum: 'New datum on the model', datum: 'Datum', datumLetter: 'Datum letter', freeLetters: 'Free letters', typeOne: 'Type one', letterHint: 'Next free letter, skips I, O, Q',
  text: 'Text', textPlaceholder: 'Type the note', style: 'Style', textSize: 'Text size', bold: 'Bold', leader: 'Leader', arrowStyle: 'Arrow style', more: 'More',
  toolbar: {gdt: 'GD&T frame', datum: 'Datum', text: 'Text', finish: 'Surface finish', arrow: 'Weld, arrow side', other: 'Weld, other side', shared: 'Weld'},
  // GT1b (G4, G5; "Tooltips approved (A)": names only, with the approved explanations).
  type: 'Type', roughness: 'Roughness', roughnessValue: 'Roughness value', roughnessPlaceholder: '0.0', addLine: 'Line', removeLine: 'Remove line',
  process: 'Process', custom: 'Custom…', lay: 'Lay', layTip: 'Lay (direction of the tool marks)', allAround: 'All around (every surface on this outline)',
  showProcess: 'Show Process', showAllAround: 'Show All around', standard: 'Standard',
  arrowSide: 'Arrow side', arrowSideTip: 'Arrow side (below the line)', otherSide: 'Other side', otherSideTip: 'Other side (above the line)', weldType: 'Weld type',
  contourFinish: 'Contour and finish', contour: 'Contour', finishLetter: 'Finish', removeOther: 'Remove other side', addOther: 'Other side', bothSame: 'Both the same',
  units: 'Units', fieldWeld: 'Field weld (welded on site)', tail: 'Tail note', stagger: 'Stagger', staggerTip: 'Stagger (intermittent welds offset)',
  grooveAngle: 'Groove angle and root', flip: 'Flip arrow end',
});
export const CONTOUR_NAMES = Object.freeze({none: 'None', flush: 'Flush', convex: 'Convex', concave: 'Concave'});
export const STYLE_ROWS = Object.freeze([['plain', 'Plain'], ['basic', 'Basic'], ['ref', 'Reference']].map(([key, name]) => Object.freeze({key, name})));
export const SIZE_ROWS = Object.freeze([['S', 'Small'], ['M', 'Medium'], ['L', 'Large']].map(([key, name]) => Object.freeze({key, name, px: TEXT_SIZE_PX[key]})));
// The Arrow style row (Filled default; no Both ends): AN1's five heads and their glyphs.
export const TEXT_HEADS = Object.freeze([['none', 'None'], ['open', 'Open'], ['filled', 'Filled'], ['dot', 'Dot'], ['bar', 'Bar']].map(([key, name]) => Object.freeze({key, name})));
// Card 2.52 (G7 b2): the datum's Leader end menu keeps the menus' 250 px ('datum' is the frame's datum cell menu).
export const MENU_WIDTHS = Object.freeze({sym: 340, mod: 250, datum: 250, 'datum-end': 250, letter: 250, style: 200, size: 180, leader: 230, more: 180,
  'fin-type': 280, 'fin-param': 260, 'fin-process': 200, 'fin-lay': 250, 'fin-more': 230, 'w-type': 320, 'w-cf': 270, 'w-units': 64, 'w-tail': 220, 'w-more': 250});
export const COMPACT_TEXT_W = 130;
// Card 2.53 (R6 11A; call 26): the text field's width, narrower by the "n / 300" counter's room while it shows.
export const TEXT_FIELD_W = 190;
export const TEXT_COUNTER_ROOM = 68;
export const textCounter = text => (String(text ?? '').length >= TEXT_COUNTER_FROM ? `${String(text).length} / ${TEXT_MAX}` : '');
const headGlyph = key => `head${key[0].toUpperCase()}${key.slice(1)}`;

// ---------------------------------------------------------------------------------------------------------------
// The bar model (pure)
// ---------------------------------------------------------------------------------------------------------------

// Which bars show for a draft, top to bottom, and what each carries: a frame's rows (row 2 above row 1; row 1 carries +
// Row, Done and Cancel, row 2 its own remove), the dim rule (E2: with two rows the one not edited at 40%), the locked
// symbol cell (composite row 2), and Done's enabled state (nothing blocking).
export function barModel(record, {editRow = 0, editSide = 'arrow', validation = {block: false}} = {}) {
  const done = !validation.block;
  if (record?.type === 'gdt') {
    const rows = record.gdt.rows;
    const bars = rows.map((row, index) => ({kind: 'gdt-row', row: index, label: rows.length > 1 ? `${BAR_COPY.row} ${index + 1}` : null,
      dim: rowDimmed(rows.length, index, editRow), opacity: rowDimmed(rows.length, index, editRow) ? EDIT_DIM_OPACITY : 1,
      symbolLocked: rowSymbolLocked(record.gdt, index), addRow: index === 0, addRowDisabled: rows.length >= MAX_FRAME_ROWS, remove: index > 0, ends: index === 0,
      bad: row.val !== '' && !validValue(row.val)}));
    return {bars: bars.reverse(), done};
  }
  if (record?.type === 'datum') return {bars: [{kind: 'datum', ends: true}], done};
  if (record?.type === 'text') return {bars: [{kind: 'text', ends: true}], done};
  // GT1b: one finish bar; welds mirror the symbol: the other side's bar (once added) above the arrow side's, then the shared
  // bar; the side not being edited at 40% (E2).
  if (record?.type === 'finish') return {bars: [{kind: 'finish', ends: true, bad: record.finish.lines.map(line => line.value !== '' && !validRoughness(line.value))}], done};
  if (record?.type === 'weld') {
    const other = Boolean(record.weld.other);
    const dim = side => other && editSide !== side;
    return {bars: [...(other ? [{kind: 'weld-side', side: 'other', dim: dim('other'), opacity: dim('other') ? EDIT_DIM_OPACITY : 1}] : []),
      {kind: 'weld-side', side: 'arrow', dim: dim('arrow'), opacity: dim('arrow') ? EDIT_DIM_OPACITY : 1}, {kind: 'weld-shared', ends: true}], done};
  }
  return {bars: [], done: false};
}

// ---------------------------------------------------------------------------------------------------------------
// Markup
// ---------------------------------------------------------------------------------------------------------------

const cell = (menu, open, inner, label, {lock = false, cls = '', dataRow = null} = {}) => `<button class="gt-bc${cls}${open === menu ? ' on' : ''}${lock ? ' is-lock' : ''}" type="button"`
  + `${lock ? ' disabled' : ` data-gt="menu" data-m="${menu}" aria-haspopup="menu" aria-expanded="${open === menu}"`}${dataRow !== null ? ` data-row="${dataRow}"` : ''} aria-label="${esc(label)}" ${tip(label)}>${inner}${lock ? '' : chevron(open === menu)}</button>`;
const pop = (key, open, body, width) => open === key ? `<div class="xa-pop gt-pop" data-menu="${key}" role="menu" style="width:${width}px">${body}</div>` : '';
// Card 2.50: Done is the Annotate bar's outlined button with the Enter keycap (annotate-bar.js doneButtonHTML); off while
// something blocks it (a taken datum letter, a frame with no tolerance), when Enter does nothing either (2.48).
// Card 01a (KYU-275, 2C): a saved callout's bar ends with the red bin after Cancel, behind a separator (never a first
// draft); without the right to edit the file it is greyed with the reason (aria-disabled, the lab tooltip) and does nothing.
const ends = (done, {saved = false, canEdit = true} = {}) => `${doneButtonHTML('data-gt="done"', BAR_COPY.done, {disabled: !done})}<button class="xa-xbtn xa-cancel" type="button" data-gt="cancel">${BAR_COPY.cancel}</button>`
  + (saved ? `${SEP}${binButtonHTML('data-gt="delete"', BAR_COPY.delete, {canEdit})}` : '');
const endsOf = view => ends(view.model.done, {saved: view.saved, canEdit: view.canEdit !== false});
const ph = '<span class="gt-ph">–</span>';
const switchRow = (label, on, action, extra = '') => `<button class="xa-rw" type="button" role="menuitemcheckbox" aria-checked="${on}" data-gt="${action}"${extra}><span>${esc(label)}</span><span class="xa-swt${on ? ' on' : ''}" aria-hidden="true"><i></i></span></button>`;

export function symbolTitleHTML(key) {
  const info = symbolInfo(key) || symbolInfo('position');
  return `${g(info.key, 20)}<span class="gt-stitle-name">${esc(info.name)}</span><span class="need">(${esc(info.need)})</span>`;
}
function symbolMenuHTML(current, row, standard) {
  return `<div class="gt-stitle" data-gt-title>${symbolTitleHTML(current)}</div><div class="gt-div"></div>`
    + symbolGroups(standard).map(group => `<div class="xa-lb">${esc(group.label)}</div><div class="gt-symrow" role="group" aria-label="${esc(group.label)}">${group.symbols.map(symbol =>
      `<button class="gt-sy${symbol.key === current ? ' on' : ''}" type="button" role="menuitemradio" aria-checked="${symbol.key === current}" data-gt="sym" data-row="${row}" data-v="${symbol.key}" data-sy="${symbol.key}" aria-label="${esc(symbol.name)}">${g(symbol.key, 18)}</button>`).join('')}</div>`).join('');
}
function modMenuHTML(row, data, sym) {
  const ext = data.ext;
  const profile = PROFILE_SYMBOLS.includes(sym);
  const seg = [['', BAR_COPY.none], ['M', 'MMC'], ['L', 'LMC']].map(([key, name]) => `<button class="${data.mod === key ? 'on' : ''}" type="button" aria-pressed="${data.mod === key}" data-gt="mod" data-row="${row}" data-v="${key}">${key ? g(`mod${key}`, 15) : ''}${name}</button>`).join('');
  const toggle = (key, name) => `<button class="gt-mc${ext[key] ? ' on' : ''}" type="button" aria-pressed="${Boolean(ext[key])}" data-gt="ext" data-row="${row}" data-v="${key}" aria-label="${esc(name)}" ${tip(name)}>${g(`mod${key}`, key === 'ST' ? 16 : 18)}</button>`;
  return `<div class="xa-lb">${BAR_COPY.materialCondition}</div><div class="gt-seg" role="group" aria-label="${BAR_COPY.materialCondition}">${seg}</div>`
    + `<div class="xa-lb">${BAR_COPY.zone}</div>`
    + `<div class="xa-rw gt-static${ext.P ? ' on' : ''}"><button class="gt-plain" type="button" data-gt="ext" data-row="${row}" data-v="P" aria-pressed="${Boolean(ext.P)}">${g('modP', 18)}${BAR_COPY.projected}</button><input class="xa-inbox gt-in-sm" data-gt-in="proj" data-row="${row}" data-focus="proj-${row}" value="${esc(typeof ext.P === 'string' ? ext.P : '')}" placeholder="–" inputmode="decimal" spellcheck="false" aria-label="${BAR_COPY.projectedHeight}"></div>`
    + `<button class="xa-rw${ext.U ? ' on' : ''}" type="button" data-gt="ext" data-row="${row}" data-v="U" aria-pressed="${Boolean(ext.U)}" ${profile ? '' : 'disabled'}>${g('modU', 18)}${BAR_COPY.unequal}<span class="k">${BAR_COPY.profileOnly}</span></button>`
    + `<div class="xa-lb">${BAR_COPY.other}</div><div class="gt-symrow">${toggle('F', BAR_COPY.freeState)}${toggle('T', BAR_COPY.tangentPlane)}${toggle('ST', BAR_COPY.statistical)}</div>`;
}
function datumMenuHTML(row, index, data, datums) {
  const current = data.datums[index];
  const rows = datums.map(datum => `<button class="xa-rw${datum.letter === current ? ' on' : ''}" type="button" role="menuitemradio" aria-checked="${datum.letter === current}" data-gt="datum" data-row="${row}" data-cell="${index}" data-v="${esc(datum.letter)}"><span class="gt-gsym">${esc(datum.letter)}</span><span class="gt-feat">${esc(datum.feature)}</span></button>`).join('');
  const common = current && current.includes('-') ? current : '';
  const mod = data.datumMods[index];
  return `<div class="xa-lb">${BAR_COPY.datumsOnModel}</div>${rows}`
    + `<button class="xa-rw${!current ? ' on' : ''}" type="button" role="menuitemradio" aria-checked="${!current}" data-gt="datum" data-row="${row}" data-cell="${index}" data-v=""><span class="gt-gsym is-none">–</span>${BAR_COPY.none}</button>`
    + `<div class="xa-rw gt-static"><span class="xa-lb gt-inline">${BAR_COPY.type}</span><input class="xa-inbox gt-in-sm" data-gt-in="common" data-row="${row}" data-cell="${index}" data-focus="common-${row}-${index}" value="${esc(common)}" placeholder="${BAR_COPY.commonPlaceholder}" spellcheck="false" autocomplete="off" aria-label="${BAR_COPY.commonDatum}"><span class="k">${BAR_COPY.commonNote}</span></div>`
    + `<div class="xa-lb">${BAR_COPY.datumModifier}</div><div class="gt-seg" role="group" aria-label="${BAR_COPY.datumModifier}">${[['', BAR_COPY.none], ['M', 'MMC'], ['L', 'LMC']].map(([key, name]) => `<button class="${mod === key ? 'on' : ''}" type="button" aria-pressed="${mod === key}" data-gt="datum-mod" data-row="${row}" data-cell="${index}" data-v="${key}" ${current ? '' : 'disabled'} aria-label="${name}">${key ? g(`mod${key}`, 15) : BAR_COPY.none}</button>`).join('')}</div>`
    + `<div class="gt-div"></div><button class="xa-rw gt-new" type="button" data-gt="new-datum" data-row="${row}" data-cell="${index}">${rowGlyph('zoomIn', 14)}${BAR_COPY.newDatum}</button>`;
}

function gdtRowBar(record, bar, view) {
  const {menu, standard} = view;
  const row = record.gdt.rows[bar.row];
  const sym = bar.symbolLocked ? record.gdt.rows[0].sym : row.sym;
  const i = bar.row;
  const datumCells = Array.from({length: DATUM_CELLS}, (_, k) => {
    const key = `d${i}${k}`;
    const text = row.datums[k] ? `${esc(row.datums[k])}${row.datumMods[k] ? g(`mod${row.datumMods[k]}`, 13) : ''}` : ph;
    return `<span class="xa-anc">${cell(key, menu, text, BAR_COPY.datums[k], {dataRow: i})}${pop(key, menu, datumMenuHTML(i, k, row, view.datums), MENU_WIDTHS.datum)}</span>`;
  }).join('');
  const modText = row.mod ? g(`mod${row.mod}`, 18) : ph;
  const extras = ['P', 'U', 'F', 'T', 'ST'].filter(key => row.ext[key]).length;
  const compact = view.compact;
  return `<div class="x-bar xa-tbar gt-bar${bar.dim ? ' is-dim' : ''}${compact ? ' is-compact' : ''}" role="toolbar" aria-label="${BAR_COPY.toolbar.gdt}${bar.label ? `, ${bar.label}` : ''}" data-mk="bar-gdt-${i}" data-gt-row="${i}" data-escape-cancels-draft>`
    + (bar.label ? `<span class="gt-rowlab">${esc(bar.label)}</span>` : '')
    + `<span class="xa-anc">${cell(`sym${i}`, menu, g(sym, 18), BAR_COPY.symbol, {lock: bar.symbolLocked, dataRow: i})}${pop(`sym${i}`, menu, symbolMenuHTML(row.sym, i, standard), MENU_WIDTHS.sym)}</span>${SEP}`
    + `<button class="gt-mc${row.dia ? ' on' : ''}" type="button" data-gt="dia" data-row="${i}" aria-pressed="${row.dia}" aria-label="${BAR_COPY.diameter}" ${tip(BAR_COPY.diameter)}>${g('diameter', 16)}</button>`
    + `<input class="xa-inbox gt-tol${bar.bad ? ' is-bad' : ''}" data-gt-in="val" data-row="${i}" data-focus="val-${i}" value="${esc(row.val)}" placeholder="${BAR_COPY.placeholder}" inputmode="decimal" spellcheck="false" autocomplete="off" aria-label="${BAR_COPY.tolerance}" aria-invalid="${bar.bad}" ${tip(BAR_COPY.tolerance)}>`
    + `<span class="xa-anc">${cell(`mod${i}`, menu, `${modText}${extras ? `<span class="gt-more-n">+${extras}</span>` : ''}`, BAR_COPY.modifiers, {dataRow: i})}${pop(`mod${i}`, menu, modMenuHTML(i, row, sym), MENU_WIDTHS.mod)}</span>${SEP}`
    + datumCells + SEP
    + (bar.addRow
      ? (compact
        ? `<span class="xa-anc"><button class="xa-tbb${menu === 'more' ? ' on' : ''}" type="button" data-gt="menu" data-m="more" aria-haspopup="menu" aria-expanded="${menu === 'more'}" aria-label="${BAR_COPY.more}" ${tip(BAR_COPY.more)}>${rowGlyph('more')}</button>${pop('more', menu, `<button class="xa-rw" type="button" role="menuitem" data-gt="add-row" ${bar.addRowDisabled ? 'disabled' : ''}>${rowGlyph('zoomIn', 14)}${BAR_COPY.addRow}</button>`, MENU_WIDTHS.more)}</span>`
        : `<button class="xa-xbtn gt-add" type="button" data-gt="add-row" ${bar.addRowDisabled ? 'disabled' : ''}>${rowGlyph('zoomIn', 14)}${BAR_COPY.addRow}</button>`)
        + SEP + endsOf(view)
      : `<button class="xa-tbb" type="button" data-gt="remove-row" data-row="${i}" aria-label="${BAR_COPY.removeRow}" ${tip(BAR_COPY.removeRow)}>${rowGlyph('close', 14)}</button>`)
    + '</div>';
}

function datumBarHTML(record, view) {
  const {menu} = view;
  const used = view.usedLetters;
  const free = freeDatumLetters(used);
  const letters = `<div class="xa-lb">${BAR_COPY.freeLetters}</div><div class="gt-letters" role="group" aria-label="${BAR_COPY.freeLetters}">${free.map(letter => `<button class="gt-sy${letter === record.datum.letter ? ' on' : ''}" type="button" data-gt="letter" data-v="${letter}" aria-pressed="${letter === record.datum.letter}">${letter}</button>`).join('')}</div>`
    + `<div class="xa-rw gt-static"><span class="xa-lb gt-inline">${BAR_COPY.typeOne}</span><input class="xa-inbox gt-in-sm" data-gt-in="letter" data-focus="letter" value="${record.datum.letter.length > 1 ? esc(record.datum.letter) : ''}" maxlength="2" spellcheck="false" autocomplete="off" aria-label="${BAR_COPY.typeOne}"></div>`;
  // Card 2.52 (batch-1 R3 1B, R4 14A, G7 a3 b2 c4; call 5): the Leader end dropdown between the letter hint and Done. Its
  // button shows the choice's glyph and name ("⇄ Auto"), no "End:" label; its menu the header and the four rows, a check on
  // the chosen one, Auto's lab tooltip beside its row.
  const chosen = datumEndOf(record);
  const current = DATUM_END_ROWS.find(row => row.key === chosen);
  const endRows = `<div class="xa-lb">${DATUM_END_HEADER}</div>` + DATUM_END_ROWS.map(row => `<button class="xa-rw gt-end-row${row.key === chosen ? ' on' : ''}" type="button" role="menuitemradio"`
    + ` aria-checked="${row.key === chosen}" data-gt="datum-end" data-v="${row.key}"${row.tip ? ` data-tip="${esc(row.tip)}" data-tip-pos="right" data-tip-focus aria-description="${esc(row.tip)}"` : ''}>${rowGlyph(row.glyph, 16)}<span>${esc(row.name)}</span>`
    + `${row.key === chosen ? `<span class="k gt-check" aria-hidden="true">${rowGlyph('check', 16)}</span>` : ''}</button>`).join('');
  return `<div class="x-bar xa-tbar gt-bar${view.compact ? ' is-compact' : ''}" role="toolbar" aria-label="${BAR_COPY.toolbar.datum}" data-mk="bar-datum" data-escape-cancels-draft>`
    + `<span class="gt-rowlab">${BAR_COPY.datum}</span>`
    + `<span class="xa-anc">${cell('letter', menu, `<span class="gt-gsym">${esc(record.datum.letter)}</span>`, BAR_COPY.datumLetter)}${pop('letter', menu, letters, MENU_WIDTHS.letter)}</span>`
    + `<span class="gt-hint">${BAR_COPY.letterHint}</span>${SEP}`
    + `<span class="xa-anc">${cell('datum-end', menu, `${rowGlyph(current.glyph, 16)}<span class="gt-cell-text">${esc(current.name)}</span>`, DATUM_END_HEADER, {cls: ' gt-txt gt-end'})}${pop('datum-end', menu, endRows, MENU_WIDTHS['datum-end'])}</span>`
    + `${SEP}${endsOf(view)}</div>`;
}

function textBarHTML(record, view) {
  const {menu} = view;
  const text = record.text;
  const leader = record.leader;
  const styleRows = STYLE_ROWS.map(row => `<button class="xa-rw${text.style === row.key ? ' on' : ''}" type="button" role="menuitemradio" aria-checked="${text.style === row.key}" data-gt="style" data-v="${row.key}">${esc(row.name)}<span class="k"><span class="gt-smp is-${row.key}">${row.key === 'ref' ? '(Aa)' : 'Aa'}</span></span></button>`).join('');
  const sizeRows = SIZE_ROWS.map(row => `<button class="xa-rw${text.size === row.key ? ' on' : ''}" type="button" role="menuitemradio" aria-checked="${text.size === row.key}" data-gt="size" data-v="${row.key}" style="font-size:${row.px}px">${esc(row.name)}</button>`).join('');
  const heads = `${switchRow(BAR_COPY.leader, leader.enabled, 'leader')}<div class="gt-div"></div><div class="xa-lb">${BAR_COPY.arrowStyle}</div><div class="xa-heads" role="group" aria-label="${BAR_COPY.arrowStyle}">${TEXT_HEADS.map(head => `<button class="${head.key === leader.end ? 'on' : ''}" type="button" data-gt="end" data-v="${head.key}" aria-label="${head.name}" aria-pressed="${head.key === leader.end}" ${tip(head.name)} ${leader.enabled ? '' : 'disabled'}>${rowGlyph(headGlyph(head.key), 18)}</button>`).join('')}</div>`;
  const current = STYLE_ROWS.find(row => row.key === text.style);
  const size = SIZE_ROWS.find(row => row.key === text.size);
  // Card 2.53 (R2 11, R2 12, G12, G13; calls 25, 26): the field is a one-line textarea (Shift+Enter adds a line), holding
  // at most TEXT_MAX characters, its words muted while the caret is on the box; the counter follows it from 250. The
  // parser drops the first line break after <textarea>, so a text's own first line break stays.
  const counter = textCounter(text.text);
  const width = Math.max(80, (view.compact ? COMPACT_TEXT_W : TEXT_FIELD_W) - (counter ? TEXT_COUNTER_ROOM : 0));
  return `<div class="x-bar xa-tbar gt-bar${view.compact ? ' is-compact' : ''}" role="toolbar" aria-label="${BAR_COPY.toolbar.text}" data-mk="bar-text" data-escape-cancels-draft>`
    + `<textarea class="xa-inbox gt-text${view.caret === 'box' ? ' is-muted' : ''}" data-gt-in="text" data-focus="text" rows="1" wrap="off" maxlength="${TEXT_MAX}" placeholder="${BAR_COPY.textPlaceholder}" spellcheck="true" autocomplete="off" aria-label="${BAR_COPY.text}" style="width:${width}px;font-family:var(--font-sans)">\n${esc(text.text)}</textarea>`
    + `${counter ? `<span class="gt-count" data-mk="text-count" aria-live="polite">${counter}</span>` : ''}${SEP}`
    + `<span class="xa-anc">${cell('style', menu, `<span class="gt-cell-text">${esc(current.name)}</span>`, BAR_COPY.style, {cls: ' gt-txt'})}${pop('style', menu, styleRows, MENU_WIDTHS.style)}</span>`
    + `<span class="xa-anc">${cell('size', menu, `<span class="gt-cell-text">${esc(size.name)}</span>`, BAR_COPY.textSize, {cls: ' gt-txt'})}${pop('size', menu, sizeRows, MENU_WIDTHS.size)}</span>`
    + `<button class="gt-mc gt-bold${text.bold ? ' on' : ''}" type="button" data-gt="bold" aria-pressed="${text.bold}" aria-label="${BAR_COPY.bold}" ${tip(BAR_COPY.bold)}>B</button>${SEP}`
    + `<span class="xa-anc">${cell('leader', menu, rowGlyph(leader.enabled ? headGlyph(leader.end) : 'headNone', 18), BAR_COPY.leader)}${pop('leader', menu, heads, MENU_WIDTHS.leader)}</span>${SEP}`
    + `${endsOf(view)}</div>`;
}

// ---- GT1b: the surface finish bar (G4) ----
const chg = (kind, extra = '') => `data-gt="ch" data-k="${kind}"${extra}`;
const switchCh = (label, on, kind, extra = '') => `<button class="xa-rw" type="button" role="menuitemcheckbox" aria-checked="${on}" ${chg(kind, extra)}><span>${esc(label)}</span><span class="xa-swt${on ? ' on' : ''}" aria-hidden="true"><i></i></span></button>`;
function finishBarHTML(record, bar, view) {
  const {menu} = view;
  const f = record.finish;
  const type = FINISH_TYPES.find(item => item.key === f.removal);
  const unit = FINISH_UNIT_TEXT[f.unit];
  const typeMenu = FINISH_TYPES.map(item => `<button class="xa-rw${item.key === f.removal ? ' on' : ''}" type="button" role="menuitemradio" aria-checked="${item.key === f.removal}" ${chg('fin-removal', ` data-v="${item.key}"`)}>${g(item.glyph, 16)}${esc(item.name)}</button>`).join('');
  // Review2 Minor 8: ISO offers no Rmax.
  const paramMenu = line => finishParamsFor(record.standard || f.standard).map(key => `<button class="xa-rw${f.lines[line].param === key ? ' on' : ''}" type="button" role="menuitemradio" aria-checked="${f.lines[line].param === key}" ${chg('fin-param', ` data-v="${key}" data-line="${line}"`)}><span class="gt-mono">${key}</span><span class="k">${esc(FINISH_PARAM_NAMES[key])}</span></button>`).join('');
  const lineCells = f.lines.map((line, index) => `<span class="xa-anc">${cell(`fin-param${index}`, menu, `<span class="gt-cell-text gt-mono">${line.param}</span>`, BAR_COPY.roughness)}${pop(`fin-param${index}`, menu, paramMenu(index), MENU_WIDTHS['fin-param'])}</span>`
    + `<input class="xa-inbox gt-rough${bar.bad[index] ? ' is-bad' : ''}" ${`data-gt-in="ch" data-k="fin-value" data-line="${index}"`} data-focus="fin-value-${index}" value="${esc(line.value)}" placeholder="${BAR_COPY.roughnessPlaceholder}" inputmode="decimal" spellcheck="false" autocomplete="off" aria-label="${BAR_COPY.roughnessValue}"><span class="xa-unit gt-unit">${unit}</span>`
    + (index > 0 ? `<button class="xa-tbb" type="button" ${chg('fin-remove-line', ` data-line="${index}"`)} aria-label="${BAR_COPY.removeLine}" ${tip(BAR_COPY.removeLine)}>${rowGlyph('close', 12)}</button>` : '')).join('');
  const processMenu = PROCESSES.map(name => `<button class="xa-rw${f.process === name ? ' on' : ''}" type="button" role="menuitem" ${chg('fin-process-pick', ` data-v="${name}"`)}>${esc(name)}</button>`).join('')
    + `<div class="gt-div"></div><button class="xa-rw" type="button" role="menuitem" ${chg('fin-process-custom')}>${BAR_COPY.custom}</button>`;
  const layMenu = LAY_ROWS.map(row => `<button class="xa-rw${f.lay === row.key ? ' on' : ''}" type="button" role="menuitemradio" aria-checked="${f.lay === row.key}" ${chg('fin-lay', ` data-v="${esc(row.key)}"`)}><span class="gt-lay">${row.glyph ? g(row.glyph, 16) : ''}</span>${esc(row.name)}</button>`).join('');
  const moreMenu = switchCh(BAR_COPY.showProcess, f.showProcess, 'fin-show-process') + switchCh(BAR_COPY.showAllAround, f.showAllAround, 'fin-show-around')
    + `<div class="xa-lb">${BAR_COPY.standard}</div><div class="gt-seg" role="group" aria-label="${BAR_COPY.standard}">${[['iso', 'ISO'], ['asme', 'ASME']].map(([key, name]) => `<button class="${f.standard === key ? 'on' : ''}" type="button" aria-pressed="${f.standard === key}" ${chg('fin-standard', ` data-v="${key}"`)}>${name}</button>`).join('')}</div>`;
  return `<div class="x-bar xa-tbar gt-bar${view.compact ? ' is-compact' : ''}" role="toolbar" aria-label="${BAR_COPY.toolbar.finish}" data-mk="bar-finish" data-escape-cancels-draft>`
    + `<span class="xa-anc">${cell('fin-type', menu, g(type.glyph, 18), BAR_COPY.type)}${pop('fin-type', menu, typeMenu, MENU_WIDTHS['fin-type'])}</span>${SEP}`
    + lineCells
    + (f.lines.length < MAX_FINISH_LINES ? `<button class="xa-xbtn gt-add" type="button" ${chg('fin-add-line')}>${rowGlyph('zoomIn', 14)}${BAR_COPY.addLine}</button>` : '')
    + (f.showProcess ? `${SEP}<span class="xa-anc gt-split"><input class="xa-inbox gt-process" data-gt-in="ch" data-k="fin-process" data-focus="fin-process" value="${esc(f.process)}" placeholder="${BAR_COPY.process}" spellcheck="false" autocomplete="off" aria-label="${BAR_COPY.process}" ${tip(BAR_COPY.process)}>`
      + `<button class="gt-bc gt-split-tail${menu === 'fin-process' ? ' on' : ''}" type="button" data-gt="menu" data-m="fin-process" aria-haspopup="menu" aria-expanded="${menu === 'fin-process'}" aria-label="${BAR_COPY.process}">${chevron(menu === 'fin-process')}</button>${pop('fin-process', menu, processMenu, MENU_WIDTHS['fin-process'])}</span>` : '')
    + `${SEP}<span class="xa-anc">${cell('fin-lay', menu, `<span class="gt-cell-text">${f.lay ? `${BAR_COPY.lay} ${esc(f.lay)}` : BAR_COPY.lay}</span>`, BAR_COPY.layTip, {cls: ' gt-txt'})}${pop('fin-lay', menu, layMenu, MENU_WIDTHS['fin-lay'])}</span>`
    + (f.showAllAround ? `<button class="gt-mc${f.allAround ? ' on' : ''}" type="button" ${chg('fin-around')} aria-pressed="${f.allAround}" aria-label="${BAR_COPY.allAround}" ${tip(BAR_COPY.allAround)}>${g('allAround', 16)}</button>` : '')
    + `<span class="xa-anc"><button class="xa-tbb${menu === 'fin-more' ? ' on' : ''}" type="button" data-gt="menu" data-m="fin-more" aria-haspopup="menu" aria-expanded="${menu === 'fin-more'}" aria-label="${BAR_COPY.more}" ${tip(BAR_COPY.more)}>${rowGlyph('more')}</button>${pop('fin-more', menu, moreMenu, MENU_WIDTHS['fin-more'])}</span>`
    + `${SEP}${endsOf(view)}</div>`;
}

// ---- GT1b: the weld bars (G5) ----
function weldTypeMenu(current, side) {
  return `<div class="gt-stitle" data-gt-title data-weld>${weldTitleHTML(current)}</div><div class="gt-div"></div>`
    + WELD_GROUPS.map(group => `<div class="xa-lb">${esc(group.label)}</div><div class="gt-symrow" role="group" aria-label="${esc(group.label)}">${group.symbols.map(symbol =>
      `<button class="gt-sy${symbol.key === current ? ' on' : ''}" type="button" role="menuitemradio" aria-checked="${symbol.key === current}" ${chg('w-type', ` data-v="${symbol.key}" data-side="${side}"`)} data-wy="${symbol.key}" aria-label="${esc(symbol.name)}">${g(`weld${symbol.key[0].toUpperCase()}${symbol.key.slice(1)}`, 18)}</button>`).join('')}</div>`).join('');
}
export const weldTitleHTML = key => `${g(`weld${key[0].toUpperCase()}${key.slice(1)}`, 20)}<span class="gt-stitle-name">${esc(weldName(key))}</span>`;
function weldField(side, key, value, {disabled = false, suffix = ''} = {}) {
  const label = WELD_FIELD_LABELS[key];
  const width = Math.max(2, String(value || '').length + 1);
  return `<label class="gt-wf${disabled ? ' is-off' : ''}"><span class="gt-wf-label">${esc(label)}</span><input class="gt-wf-in" data-gt-in="ch" data-k="w-field" data-side="${side}" data-key="${key}" data-focus="w-${side}-${key}" value="${esc(value)}" size="${width}" placeholder="–" spellcheck="false" autocomplete="off" aria-label="${esc(label)}"${disabled ? ' disabled' : ''}>${suffix ? `<span class="gt-wf-suffix">${suffix}</span>` : ''}</label>`;
}
function weldSideBar(record, bar, view) {
  const {menu} = view;
  const w = record.weld, side = bar.side;
  const same = side === 'other' && w.same;
  const s = side === 'other' ? weldOther(w) : w.arrow;
  const kind = weldKind(s.type);
  const fields = WELD_FIELDS[kind].filter(key => kind !== 'groove' || key === 'depth' || w.show.groove);
  const cf = `<div class="xa-lb">${BAR_COPY.contour}</div><div class="gt-seg" role="group" aria-label="${BAR_COPY.contour}">${CONTOURS.map(key => `<button class="${s.contour === key ? 'on' : ''}" type="button" aria-pressed="${s.contour === key}" ${chg('w-contour', ` data-v="${key}" data-side="${side}"`)}>${key === 'none' ? CONTOUR_NAMES.none : g(`contour${key[0].toUpperCase()}${key.slice(1)}`, 16)}</button>`).join('')}</div>`
    + `<div class="xa-lb">${BAR_COPY.finishLetter}</div><div class="gt-letters gt-letters-8" role="group" aria-label="${BAR_COPY.finishLetter}">${WELD_FINISHES.map(key => `<button class="gt-sy${s.finish === key ? ' on' : ''}" type="button" aria-pressed="${s.finish === key}" ${chg('w-finish', ` data-v="${key}" data-side="${side}"`)}>${key || '–'}</button>`).join('')}</div>`;
  const cfInner = s.contour !== 'none' ? `${g(`contour${s.contour[0].toUpperCase()}${s.contour.slice(1)}`, 16)}${s.finish ? `<span class="gt-mono">${s.finish}</span>` : ''}` : '<span class="gt-ph">–</span>';
  return `<div class="x-bar xa-tbar gt-bar gt-weld-bar${bar.dim ? ' is-dim' : ''}${view.compact ? ' is-compact' : ''}" role="toolbar" aria-label="${BAR_COPY.toolbar[side]}" data-mk="bar-weld-${side}" data-weld-side="${side}" data-escape-cancels-draft>`
    + `<span class="gt-rowlab" ${tip(side === 'arrow' ? BAR_COPY.arrowSideTip : BAR_COPY.otherSideTip)}>${side === 'arrow' ? BAR_COPY.arrowSide : BAR_COPY.otherSide}</span>`
    + `<span class="xa-anc">${cell(`w-type-${side}`, menu, g(`weld${s.type[0].toUpperCase()}${s.type.slice(1)}`, 18), BAR_COPY.weldType, {lock: same})}${pop(`w-type-${side}`, menu, weldTypeMenu(s.type, side), MENU_WIDTHS['w-type'])}</span>`
    + fields.map(key => weldField(side, key, s.fields[key], {disabled: same, suffix: key === 'angle' ? '°' : ''})).join('')
    + (w.show.contour ? `<span class="xa-anc">${cell(`w-cf-${side}`, menu, cfInner, BAR_COPY.contourFinish, {lock: same})}${pop(`w-cf-${side}`, menu, cf, MENU_WIDTHS['w-cf'])}</span>` : '')
    + (side === 'other' ? `${SEP}<button class="xa-tbb" type="button" ${chg('w-remove-other')} aria-label="${BAR_COPY.removeOther}" ${tip(BAR_COPY.removeOther)}>${rowGlyph('close', 14)}</button>` : '')
    + '</div>';
}
function weldSharedBar(record, view) {
  const {menu} = view;
  const w = record.weld;
  const unitsMenu = ['mm', 'in'].map(key => `<button class="xa-rw${w.units === key ? ' on' : ''}" type="button" role="menuitemradio" aria-checked="${w.units === key}" ${chg('w-units', ` data-v="${key}"`)}>${key}</button>`).join('');
  const tailMenu = TAILS.map(t => `<button class="xa-rw${w.tail === t.key ? ' on' : ''}" type="button" role="menuitem" ${chg('w-tail-pick', ` data-v="${t.key}"`)}><span class="gt-mono">${t.key}</span><span class="k">${esc(t.name)}</span></button>`).join('')
    + `<div class="gt-div"></div><button class="xa-rw" type="button" role="menuitem" ${chg('w-tail-custom')}>${BAR_COPY.custom}</button>`;
  const moreMenu = switchCh(BAR_COPY.contourFinish, w.show.contour, 'w-show', ' data-v="contour"') + switchCh(BAR_COPY.grooveAngle, w.show.groove, 'w-show', ' data-v="groove"')
    + switchCh(BAR_COPY.stagger, w.show.stagger, 'w-show', ' data-v="stagger"').replace('<span>Stagger</span>', `<span ${tip(BAR_COPY.staggerTip)}>Stagger</span>`) + switchCh(BAR_COPY.tail, w.show.tail, 'w-show', ' data-v="tail"')
    + `<div class="gt-div"></div><button class="xa-rw" type="button" role="menuitem" ${chg('w-flip')}>${rowGlyph('flip', 16)}${BAR_COPY.flip}</button>`;
  return `<div class="x-bar xa-tbar gt-bar gt-weld-shared${view.compact ? ' is-compact' : ''}" role="toolbar" aria-label="${BAR_COPY.toolbar.shared}" data-mk="bar-weld-shared" data-escape-cancels-draft>`
    + (w.other ? switchCh(BAR_COPY.bothSame, w.same, 'w-same').replace('class="xa-rw"', 'class="xa-rw gt-inline-switch"')
      : `<button class="xa-xbtn gt-add" type="button" ${chg('w-add-other')}>${rowGlyph('zoomIn', 14)}${BAR_COPY.addOther}</button>`)
    + `${SEP}<span class="gt-units-label">${BAR_COPY.units}</span><span class="xa-anc">${cell('w-units', menu, `<span class="gt-cell-text gt-mono">${w.units}</span>`, BAR_COPY.units, {cls: ' gt-txt'})}${pop('w-units', menu, unitsMenu, MENU_WIDTHS['w-units'])}</span>${SEP}`
    + `<button class="gt-mc${w.allAround ? ' on' : ''}" type="button" ${chg('w-around')} aria-pressed="${w.allAround}" aria-label="${BAR_COPY.allAround}" ${tip(BAR_COPY.allAround)}>${g('allAround', 16)}</button>`
    + `<button class="gt-mc${w.fieldWeld ? ' on' : ''}" type="button" ${chg('w-field-weld')} aria-pressed="${w.fieldWeld}" aria-label="${BAR_COPY.fieldWeld}" ${tip(BAR_COPY.fieldWeld)}>${g('fieldWeld', 16)}</button>`
    + (w.show.tail ? `${SEP}<span class="xa-anc gt-split"><input class="xa-inbox gt-tail" data-gt-in="ch" data-k="w-tail" data-focus="w-tail" value="${esc(w.tail)}" spellcheck="false" autocomplete="off" aria-label="${BAR_COPY.tail}" ${tip(BAR_COPY.tail)}>`
      + `<button class="gt-bc gt-split-tail${menu === 'w-tail' ? ' on' : ''}" type="button" data-gt="menu" data-m="w-tail" aria-haspopup="menu" aria-expanded="${menu === 'w-tail'}" aria-label="${BAR_COPY.tail}">${chevron(menu === 'w-tail')}</button>${pop('w-tail', menu, tailMenu, MENU_WIDTHS['w-tail'])}</span>` : '')
    + `<span class="xa-anc"><button class="xa-tbb${menu === 'w-more' ? ' on' : ''}" type="button" data-gt="menu" data-m="w-more" aria-haspopup="menu" aria-expanded="${menu === 'w-more'}" aria-label="${BAR_COPY.more}" ${tip(BAR_COPY.more)}>${rowGlyph('more')}</button>${pop('w-more', menu, moreMenu, MENU_WIDTHS['w-more'])}</span>`
    + `${SEP}${endsOf(view)}</div>`;
}

// The whole slot's markup for a view: the warning line (or the blocking message), then the bars.
export function barsHTML(view) {
  const record = view.record;
  if (!record) return '';
  const lines = [view.validation?.message ? {text: view.validation.message, bad: true} : null, ...(view.validation?.warnings || []).map(text => ({text, bad: false}))].filter(Boolean);
  const warn = lines.length ? `<div class="gt-warn${lines[0].bad ? ' is-bad' : ''}" data-mk="warn" role="status">${lines.map(line => `<span>${esc(line.text)}</span>`).join('')}</div>` : '';
  const bars = view.model.bars.map(bar => bar.kind === 'gdt-row' ? gdtRowBar(record, bar, view) : bar.kind === 'datum' ? datumBarHTML(record, view)
    : bar.kind === 'finish' ? finishBarHTML(record, bar, view) : bar.kind === 'weld-side' ? weldSideBar(record, bar, view) : bar.kind === 'weld-shared' ? weldSharedBar(record, view) : textBarHTML(record, view)).join('');
  return warn + bars;
}

// ---------------------------------------------------------------------------------------------------------------
// The DOM
// ---------------------------------------------------------------------------------------------------------------

// `host` is #gdt-bars inside #bars-slot; `on`: menu(key), closeMenu(), change(change), newDatum(row, cell), done(), cancel(),
// focusRow(row); card 2.53: textFocus() (the text field took the caret), textPaste(event) (the shared paste limit),
// refocusText() (review fix 1: the caret back after a pointer press on a text bar control).
// Card 01a (KYU-275): remove() (the saved callout's bin).
export function createGdtBars({doc = document, slot, host, stage, on = {}}) {
  let view = null;
  let key = '';
  let compact = false;
  let fullWidth = 0;

  // Review M1 and M2: a redraw never replaces the focused field (its caret, its own Undo and an input method's composition
  // stay). The new markup is morphed into the old: elements are matched by their key (data-mk, else data-focus, else their
  // place), attributes and text are synced, and the focused field keeps its typed value. Only nodes that differ in kind are
  // replaced; the focused field is never among them while its key still exists.
  function redraw(html) {
    const template = doc.createElement('template');
    template.innerHTML = html;
    morphChildren(host, template.content);
  }
  const keyOf = node => node.nodeType === 1 ? (node.dataset.mk || (node.dataset.focus ? `f:${node.dataset.focus}` : `t:${node.tagName}`)) : `#${node.nodeType}`;
  function morphChildren(target, source) {
    // The focused field keeps its typed value while its key still exists. GT1b review Major 2: an unmatched node always
    // goes, focused or not (a closed menu's field, a removed row's button): nothing the new markup lacks stays behind.
    const focused = doc.activeElement;
    const active = focused?.matches?.('input, textarea') ? focused : null;
    const pool = [...target.childNodes];
    const used = new Set();
    const pairs = [...source.childNodes].map(next => {
      const key = keyOf(next);
      const match = pool.find(node => !used.has(node) && node.nodeName === next.nodeName && keyOf(node) === key) || null;
      if (match) used.add(match);
      return [next, match];
    });
    for (const node of pool) if (!used.has(node)) node.remove();
    pairs.forEach(([next, match], index) => {
      const at = target.childNodes[index] || null;
      if (match) { morphNode(match, next, active); if (at !== match) target.insertBefore(match, at); }
      else target.insertBefore(next, at);
    });
  }
  function morphNode(node, next, active) {
    if (node.nodeType === 3 || node.nodeType === 8) { if (node.nodeValue !== next.nodeValue) node.nodeValue = next.nodeValue; return; }
    for (const {name} of [...node.attributes]) if (!next.hasAttribute(name)) node.removeAttribute(name);
    for (const {name, value} of [...next.attributes]) {
      if (name === 'value' && node === active) continue;
      if (node.getAttribute(name) !== value) node.setAttribute(name, value);
    }
    if (node.tagName === 'INPUT' && node !== active && node.value !== (next.getAttribute('value') ?? '')) node.value = next.getAttribute('value') ?? '';
    if (node.tagName === 'INPUT' && node === active && node.disabled !== next.hasAttribute('disabled')) node.disabled = next.hasAttribute('disabled');
    // Card 2.53: a textarea's words are its value; the focused one keeps its own (its caret, Undo and composition).
    if (node.tagName === 'TEXTAREA') { if (node !== active && node.value !== next.textContent) node.value = next.textContent; return; }
    morphChildren(node, next);
  }

  function placeMenus() {
    const menu = host.querySelector('.xa-pop');
    if (!menu) return;
    const anchor = menu.parentElement.querySelector('button');
    // Wave 6 visual check, Major 1: inside the stage the side card overlay leaves.
    const box = uncoveredBox(stage, doc);
    const rect = anchor.getBoundingClientRect();
    menu.style.setProperty('--xa-shift', `${menuShift({centre: (rect.left + rect.right) / 2, width: menu.offsetWidth, left: box.left, right: box.right})}px`);
  }

  // The widest bar against the slot (AN1's fold rule): folded while it would not fit, unfolded once it fits again.
  function fitCompact() {
    const widest = Math.max(0, ...[...host.querySelectorAll('.gt-bar')].map(bar => bar.scrollWidth));
    if (!compact) fullWidth = widest;
    const next = fullWidth > slot.clientWidth + 0.5;
    if (next === compact) return false;
    compact = next;
    return true;
  }

  // As AN1's bar (041765f): a redraw can blur a focused field and its events render again from inside this render; that
  // render waits and runs once this one is done, with the latest view.
  let rendering = false;
  let again = null;
  function render(next) {
    if (rendering) { again = next; return; }
    rendering = true;
    try { draw(next); } finally { rendering = false; }
    if (again) { const latest = again; again = null; render(latest); }
  }
  // An input method composing (review M2): nothing redraws until its composition ends; the field then reports once.
  let composing = false;
  function draw(next) {
    view = next;
    if (composing) return;
    const shown = Boolean(view?.shown && view.record);
    host.hidden = !shown;
    if (!shown) { if (key) { key = ''; host.innerHTML = ''; } compact = false; return; }
    let html = barsHTML({...view, compact});
    if (html !== key) { key = html; redraw(html); }
    if (fitCompact()) { html = barsHTML({...view, compact}); key = html; redraw(html); }
    placeMenus();
  }

  // Hovering a symbol in the symbol menu shows it in the menu's title (4A), in place.
  host.addEventListener('mouseover', event => {
    const title = host.querySelector('[data-gt-title]');
    if (!title) return;
    // GT1b: the weld type menu's title follows the hovered symbol too.
    if (title.dataset.weld !== undefined) {
      const weld = event.target.closest?.('[data-wy]')?.dataset.wy || host.querySelector('.gt-sy.on[data-wy]')?.dataset.wy;
      if (weld && title.dataset.shows !== weld) { title.dataset.shows = weld; title.innerHTML = weldTitleHTML(weld); }
      return;
    }
    const symbol = event.target.closest?.('[data-sy]');
    const shownKey = symbol ? symbol.dataset.sy : host.querySelector('.gt-sy.on')?.dataset.sy;
    if (shownKey && title.dataset.shows !== shownKey) { title.dataset.shows = shownKey; title.innerHTML = symbolTitleHTML(shownKey); }
  });
  host.addEventListener('mouseleave', () => {
    const title = host.querySelector('[data-gt-title]');
    const weld = host.querySelector('.gt-sy.on[data-wy]')?.dataset.wy;
    if (title && weld && title.dataset.weld !== undefined) { title.dataset.shows = weld; title.innerHTML = weldTitleHTML(weld); return; }
    const chosen = host.querySelector('.gt-sy.on')?.dataset.sy;
    if (title && chosen) { title.dataset.shows = chosen; title.innerHTML = symbolTitleHTML(chosen); }
  });
  host.addEventListener('click', event => {
    const button = event.target.closest?.('[data-gt]');
    if (!button || button.disabled) return;
    if (button.getAttribute('aria-disabled') === 'true') return; // Card 01a: the bin without edit rights
    const {gt, m, v} = button.dataset;
    const row = Number(button.dataset.row ?? 0);
    const cellIndex = Number(button.dataset.cell ?? 0);
    if (button.dataset.row !== undefined) on.focusRow?.(row);
    switch (gt) {
      case 'menu': on.menu?.(m); break;
      case 'sym': on.change?.({kind: 'sym', row, value: v}); on.closeMenu?.(); break;
      case 'dia': on.change?.({kind: 'dia', row}); break;
      case 'mod': on.change?.({kind: 'mod', row, value: v}); break;
      case 'ext': on.change?.({kind: 'ext', row, key: v}); break;
      case 'datum': on.change?.({kind: 'datum', row, cell: cellIndex, value: v}); on.closeMenu?.(); break;
      case 'datum-mod': on.change?.({kind: 'datum-mod', row, cell: cellIndex, value: v}); break;
      case 'new-datum': on.closeMenu?.(); on.newDatum?.(row, cellIndex); break;
      case 'add-row': on.closeMenu?.(); on.change?.({kind: 'add-row'}); break;
      case 'remove-row': on.change?.({kind: 'remove-row', row}); break;
      case 'letter': on.change?.({kind: 'letter', value: v}); on.closeMenu?.(); break;
      case 'style': on.change?.({kind: 'style', value: v}); on.closeMenu?.(); break;
      case 'size': on.change?.({kind: 'size', value: v}); on.closeMenu?.(); break;
      case 'bold': on.change?.({kind: 'bold'}); break;
      case 'leader': on.change?.({kind: 'leader'}); break;
      case 'end': on.change?.({kind: 'end', value: v}); break;
      case 'datum-end': on.change?.({kind: 'datum-end', value: v}); on.closeMenu?.(); break; // Card 2.52
      // GT1b: the finish and weld controls, one generic change each; picking from a menu closes it.
      case 'ch': {
        const {k, side, line} = button.dataset;
        if (side) on.focusSide?.(side);
        on.change?.({kind: k, value: v, side, line: line === undefined ? undefined : Number(line)});
        if (button.closest('.xa-pop') && !button.getAttribute('role')?.includes('checkbox') && !button.closest('.gt-seg') && !button.closest('.gt-letters')) on.closeMenu?.();
        if (k === 'fin-process-custom' || k === 'w-tail-custom') { on.closeMenu?.(); queueMicrotask(() => host.querySelector(k === 'w-tail-custom' ? '[data-focus="w-tail"]' : '[data-focus="fin-process"]')?.focus()); }
        break;
      }
      case 'done': on.done?.(); break;
      case 'cancel': on.cancel?.(); break;
      case 'delete': on.remove?.(); break; // Card 01a (KYU-275, 2C)
      default: break;
    }
    // Card 2.53 review fix 1: a pointer press on a text bar's control (Bold, a Style or Size row, a leader end) gives the
    // caret back to its field once its change is drawn, so the next letter types; a keyboard press keeps focus on the
    // control, and the controller keeps it while a bar menu is open or the edit ended.
    if (event.detail > 0 && view?.record?.type === 'text') on.refocusText?.();
  });
  host.addEventListener('compositionstart', () => { composing = true; });
  // GT1b review Minor 1: the end of a composition reports once, then draws the latest view (the draft may have ended
  // meanwhile, and the draw skipped while composing never ran); a field losing focus mid-composition ends it too.
  const endComposition = target => {
    if (!composing) return;
    composing = false;
    target?.dispatchEvent?.(new Event('input', {bubbles: true}));
    if (view) render(view);
  };
  host.addEventListener('compositionend', event => endComposition(event.target));
  host.addEventListener('focusout', event => { if (composing) endComposition(event.target); });
  host.addEventListener('input', event => {
    const input = event.target;
    const kind = input.dataset?.gtIn;
    if (!kind || event.isComposing || composing) return;
    const row = Number(input.dataset.row ?? 0);
    if (input.dataset.row !== undefined) on.focusRow?.(row);
    if (kind === 'val') on.change?.({kind: 'val', row, value: input.value});
    else if (kind === 'proj') on.change?.({kind: 'proj', row, value: input.value});
    else if (kind === 'common') on.change?.({kind: 'common', row, cell: Number(input.dataset.cell ?? 0), value: input.value});
    else if (kind === 'letter') on.change?.({kind: 'letter-typed', value: input.value});
    else if (kind === 'text') on.change?.({kind: 'text', value: input.value});
    else if (kind === 'ch') {
      if (input.dataset.side) on.focusSide?.(input.dataset.side);
      if (input.classList.contains('gt-wf-in')) input.size = Math.max(2, input.value.length + 1);
      on.change?.({kind: input.dataset.k, value: input.value, side: input.dataset.side, key: input.dataset.key, line: input.dataset.line === undefined ? undefined : Number(input.dataset.line)});
    }
  });
  // A field taking focus makes its row the edited one. Only a field: a button's focus comes with its press, and a redraw
  // between the press and the release would swallow the click (the button would be replaced under the pointer).
  host.addEventListener('focusin', event => {
    // Card 2.53 (R3 5A): the text field taking focus takes the caret (the box's words mute).
    if (event.target.dataset?.gtIn === 'text') { on.textFocus?.(); return; }
    if (!event.target.matches?.('input')) return;
    const weldBar = event.target.closest?.('[data-weld-side]');
    if (weldBar) { on.focusSide?.(weldBar.dataset.weldSide); return; }
    const bar = event.target.closest?.('[data-gt-row]');
    if (bar) on.focusRow?.(Number(bar.dataset.gtRow));
  });
  // Card 2.53 (R4 17B): a paste in the text field goes through the controller's one limit handler (shared with the box).
  host.addEventListener('paste', event => { if (event.target?.dataset?.gtIn === 'text') on.textPaste?.(event); });
  // Fix-round review, Minor 3: Up, Down, Home and End walk the open bar menu's rows. W7FIX2 2: the arrows walk the grid
  // menus' tiles (Modifiers, Datum letter, Contour and finish).
  bindPopKeys(host, {doc});
  host.addEventListener('keydown', event => {
    // Enter in a menu's field closes the menu; in the bar's own field it is Done when nothing blocks.
    // GT1b review Major 4: Safari sends the Enter that confirms an input method's text after compositionend, with
    // isComposing false and keyCode 229; that Enter only confirms the text.
    if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229 || composing) return;
    const input = event.target;
    if (!input.dataset?.gtIn) return;
    // Card 2.53 (R2 11): Shift+Enter in the text field starts a new line; a plain Enter is still Done.
    if (event.shiftKey && input.dataset.gtIn === 'text') return;
    event.preventDefault();
    const menu = input.closest('.xa-pop');
    // GT1b review Major 2: focus goes to the menu's opener first, so the closing redraw removes the menu whole.
    if (menu) { menu.parentElement?.querySelector('button')?.focus({preventScroll: true}); on.closeMenu?.(); }
    else if (view?.model?.done) on.done?.();
  });
  (doc.defaultView || globalThis).addEventListener?.('resize', () => placeMenus());
  // W7FIX3 2: the slot's resize redraws the bars on the next frame, never inside the observer: a redraw that folds or
  // unfolds a bar changes the slot's own height, which inside the callback was the intermittent "ResizeObserver loop
  // completed with undelivered notifications" at 800 (a live Measure result, then a GD&T frame's box).
  let resized = 0;
  const redrawSoon = () => { if (resized) return; resized = (doc.defaultView || globalThis).requestAnimationFrame?.(() => { resized = 0; if (view?.shown) render(view); }) || 0; if (!resized && view?.shown) render(view); };
  // Card 2.33: the viewer's observer (viewerTimers), disconnected at dispose.
  const Observer = viewerTimers(doc).ResizeObserver;
  if (typeof Observer === 'function') new Observer(redrawSoon).observe(slot);

  // W7FIX3 regression fix: the fold against the slot as it is now, drawn at once (syncBarsSlot, before the lift).
  function fit() {
    if (!view?.shown || !view.record || composing || host.hidden) return;
    if (!fitCompact()) return;
    const html = barsHTML({...view, compact});
    key = html;
    redraw(html);
    placeMenus();
  }

  return {
    render,
    fit,
    placeMenus,
    get compact() { return compact; },
    get openMenu() { return host.querySelector('.xa-pop'); },
    get openMenuButton() { return host.querySelector('.xa-pop')?.parentElement.querySelector('button') || null; },
  };
}
