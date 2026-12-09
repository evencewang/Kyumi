import {CLICK_MOVE_PX} from './hover-controller.js';
import {PIN_MARK_HIT_PX} from './mark-shapes.js';
import {SEE_THROUGH_OPACITY} from './see-through.js';
import {kindLabel, severityLabel} from './pin-model.js';
import {DATUM_END_HEADER, DATUM_END_ROWS} from './annotation-model.js';
import {NO_EDIT_RIGHTS} from './annotate-menu.js';
import {AXES, DEFAULT_FRONT, DEFAULT_ORIENTATION, frontsFor} from './camera-moves.js';

// The right-click menus by place (card B1; BEHAVIOUR 8b; DECISIONS "Turn 3 review /align" round 1, items 2 and 3):
// on geometry, today's menu; on a pin, menu C (card PN1); on empty ground, the view commands, plus the selection's actions
// when something is selected (BEHAVIOUR 1.1). Pure builders: main.js gathers the facts, these decide the items, their
// order, their keys and why an item is off. context-menu.js draws them (a header, separators, a checked item).
//
// An item is {id, label, shortcut?, enabled, reason?, checked?}; {separator: true} and {header: true, label} are not
// actions. Keys are the locked table's (BEHAVIOUR 9), written as the lab writes them everywhere ("Shift+F").

export const MENU_REASONS = Object.freeze({
  // Card TX1 (gap 31): a reason stays only where the fix is not obvious (Normal to's face, wireframe, a spot move); the
  // rest are empty and the item stays disabled.
  nothingHidden: '',
  nothingSelected: '',
  selectionHidden: 'The selection is hidden', // item 15 (27 Sep, row 45): the cause is out of sight
  noGeometry: '',
  noFace: 'Select one planar face first',
  // Card U5 (turn 4 1S-d): Normal to with no face to act on, in the ground and geometry menus.
  rightClickFace: 'Right-click a face to use this',
  wireframe: 'Face picking is unavailable in wireframe',
  measureSelection: '',
  moveSpot: 'Click the model where the pin should now point',
});

export const MENU_KEYS = Object.freeze({
  'fit-all': 'F', 'view-default': 'Shift+7', 'show-all': 'Shift+Y', 'zoom-selection': 'Shift+F', 'normal-to': 'N',
  measure: 'M', comment: 'C', hide: 'Y', isolate: 'Shift+I', 'open-issue': 'Enter', 'make-transparent': 'Shift+T',
});

const SEPARATOR = Object.freeze({separator: true});
const item = (id, label, enabled, reason = '', extra = {}) => ({id, label, ...(MENU_KEYS[id] ? {shortcut: MENU_KEYS[id]} : {}), enabled: Boolean(enabled),
  ...(enabled ? {} : {reason}), ...extra});

// A right press lands on geometry when any hover the menu reads finds something there: the part (resting component
// hover), Measure's entity or Comment's target. Otherwise it is ground: empty space, a section cap (never selectable),
// or the keyboard menu key, which has no pointer.
export function menuPlace({keyboard = false, onCap = false, partUnder = false, measureUnder = false, commentUnder = false} = {}) {
  if (keyboard || onCap) return 'ground';
  return partUnder || measureUnder || commentUnder ? 'geometry' : 'ground';
}

// Show all is off with nothing hidden, in every menu (R3-14).
export const showAllItem = ({anyHidden = false} = {}) => item('show-all', 'Show all', anyHidden, MENU_REASONS.nothingHidden);

// Normal to: the face under the pointer when there is one, else the selection's one planar face (R3-14; faceTarget).
export function normalToState({faceRef = null, wireframe = false, eligibility = null} = {}) {
  if (wireframe) return {enabled: false, reason: MENU_REASONS.wireframe};
  if (!faceRef) return {enabled: false, reason: MENU_REASONS.rightClickFace};
  return {enabled: Boolean(eligibility?.enabled), reason: eligibility?.enabled ? '' : eligibility?.reason || MENU_REASONS.noFace};
}

// Comment's own item, named as the canvas names it (card U5, turn 4 1S-a): "Place Pin", key C. Its action is unchanged.
const placePinItem = comment => ({...comment, label: 'Place Pin', shortcut: MENU_KEYS.comment});

// ---------------------------------------------------------------------------------------------------------------
// Card UX4: part opacity by right-click (DECISIONS "UI pass 2" round 3 4A, round 4 4B, group 5 P2 with P2b; big
// alignment 10A; gaps 15B; follow-up 16A, 17A, 23A; clickable review 8A). Its own group after Hide and Isolate: "Make
// transparent" (Shift+T), then the Opacity row: a small number field (0 to 100 %) over a full-width slider. The menu
// acts on its targets (the selection, one part, or a tree row's parts); values are whole percents.
// ---------------------------------------------------------------------------------------------------------------

// The default Make transparent value when the slider has no last value under 100 (23A): see-through's 40%.
// The Opacity row's kind (wave 3, AS1 live finding).
export const OPACITY_ROW = 'opacity-row';
export const isOpacityRow = item => item?.row === OPACITY_ROW;

// view-cube-axes G5a (design.md 3, Menu): the row kinds Cube Settings adds, known by their kind only, as the Opacity row.
// context-menu.js draws them; G5b builds Cube Settings from them.
// - A value row is an ordinary row with `valueText` ("+Z"): the value sits before the submenu chevron (or at the row's
//   end without one) and the row is named aloud as "Up axis, plus Z" (spokenAxis). (`value` stays the row's own payload,
//   as the Leader end rows use it, and is never drawn.)
// - The switch row, {row: SWITCH_ROW, id, label, glyph, segments: [{value, label}], selected, enabled?}: a segmented
//   switch at the row's end (Projection's Ortho | Persp.). A press on another segment runs onAction({...item, value})
//   and the menu stays open.
// - The block row, {row: BLOCK_ROW, id, label, glyph, value, min, max, step, resetValue?, text?, note?, rangeLabel?,
//   resetLabel?, enabled?} (the Size block): glyph, label, the value's `text` and its `note` ("fits at 145%"), each a
//   string or a function of the value, a grey underlined Reset (with `resetValue`), and the slider on its own row
//   spanning the block. It reports through onRange({phase: 'input' | 'commit', item, value}); the menu stays open.
// - An axis dot is the glyph `axisX`, `axisY` or `axisZ` on any row; such a row is named aloud ("minus Y").
export const SWITCH_ROW = 'switch-row';
export const BLOCK_ROW = 'block-row';
export const isSwitchRow = item => item?.row === SWITCH_ROW;
export const isBlockRow = item => item?.row === BLOCK_ROW;

export const TRANSPARENT_PERCENT = Math.round(SEE_THROUGH_OPACITY * 100);

// A stored opacity (0 to 1, missing is 1) as a whole percent.
export const toPercent = opacity => Math.round(Math.max(0, Math.min(1, Number.isFinite(opacity) ? opacity : 1)) * 100);

// The number field's text as a percent: a number, rounded and kept 0 to 100 (16A); null when it is not a number yet
// (empty, "-", "4e"), so nothing changes while it is typed.
export function clampPercent(text) {
  const raw = String(text ?? '').trim();
  if (!raw || !/^[+]?\d*\.?\d+$|^[+]?\d+\.?$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value))) : null;
}

// What the row shows for its targets' percents: their common value in the field and on the slider; when they differ the
// field is empty and the slider sits faint at their average (10A, 17A, 8A). No targets reads as 100.
export function opacityView(percents = []) {
  const values = (percents || []).filter(Number.isFinite);
  if (!values.length) return {value: 100, mixed: false, average: 100};
  const average = Math.round(values.reduce((sum, value) => sum + value, 0) / values.length);
  const common = values.every(value => value === values[0]);
  return {value: common ? values[0] : null, mixed: !common, average: common ? values[0] : average};
}

// Make transparent (15B, 23A): when every target is at 100% they go to the slider's last value, or to 40% when that last
// value is 100 or there is none; otherwise they all go back to 100%. Per part, never global see-through.
export function makeTransparentValue(percents = [], last = null) {
  const opaque = (percents || []).every(value => value >= 100);
  if (!opaque) return 100;
  return Number.isFinite(last) && last < 100 ? Math.max(0, Math.round(last)) : TRANSPARENT_PERCENT;
}

// The slider's last value (session memory): the final value of an edit of the slider or the field, 100 included (UX4
// stack-top review, Major 3: a drag up to 100 left its last value under 100 behind). makeTransparentValue reads a last
// value of 100 as 40% (23A).
export const nextLastOpacity = (last, applied) => Number.isFinite(applied) ? Math.max(0, Math.min(100, Math.round(applied))) : last;

// The Opacity row's edits (context-menu.js onOpacity), without the lab: one Undo step per drag or typed value (a
// transaction from the first applied value to the edit's end); the model follows at most once a frame through `frame`
// (a createFrameThrottle over {partIds, value}); the slider's last value is the edit's final value, set once at its end
// (UX4 stack-top review, Major 3). `inspection` is the lab's Undo transaction ({inTransaction, begin, cancel, finish,
// value}); `canApply()` says a model is loaded; `record(phase)` records the change; `restore(value)` puts a cancelled
// edit back; `sync()` redraws the lab's UI.
export function createOpacityEdits({inspection, frame, canApply = () => true, record = () => {}, restore = () => {}, sync = () => {}} = {}) {
  let edit = null;
  let last = null;
  function handle({phase, item, value} = {}) {
    const partIds = item?.partIds || [];
    if (phase === 'begin') { edit = {partIds, value: null}; return; }
    if (phase === 'input') {
      if (!canApply() || !partIds.length) return;
      if (!inspection.inTransaction) inspection.begin();
      edit = {partIds, value};
      frame.push({partIds, value});
      return;
    }
    if (phase === 'cancel') {
      frame.cancel();
      edit = null;
      if (inspection.cancel()) restore(inspection.value);
      return;
    }
    // 'commit' and 'close': the edit ends with one Undo step.
    if (!edit && !frame.pending) return;
    frame.flush();
    if (Number.isFinite(edit?.value)) last = nextLastOpacity(last, edit.value);
    edit = null;
    record(phase);
    inspection.finish();
    sync();
  }
  return {
    handle,
    // The slider's last value in percent, null until an edit applied one.
    get last() { return last; },
    // A value applied outside the row (the harness): it is the last value too.
    applied(value) { last = nextLastOpacity(last, value); },
  };
}

// Coordinator ruling (26 Sep, UX4 live finding 1): the right-click menu on the model targets the nearest part under the
// pointer that is drawn (opacity above 0), whatever Pick see-through parts says, so a translucent part's own menu can
// bring its opacity back; a left click keeps the pick rule. `hits` come nearest first, every part's (transparent picking
// on); `opacityOf(partId)` is the part's drawn opacity (0 to 1). Null when no drawn part is under the pointer.
export function menuTargetPart(hits = [], {opacityOf = () => 1} = {}) {
  for (const hit of hits || []) {
    const partId = hit?.entity?.partId;
    if (partId && opacityOf(partId) > 0) return partId;
  }
  return null;
}

// Card TX1 item 10 (TODO 25; reverses UX4's depth rule on coincident faces): the right-click target reads the same drawn
// pixel as the left click, the GPU id buffer's part under the pointer (`drawnPartId`), when that part is shown and drawn
// (opacity above 0). Otherwise (no id buffer, a 0% part in front) the CPU hits decide as before (menuTargetPart), so the
// wave 1 rule holds: a drawn part, opacity above 0, whatever Pick see-through parts says.
// Review M2: the pixel counts only by the left click's own rule (main.js computeHover `usable`): no face pick in
// wireframe (the id buffer keeps faces there, the left click does not take them), and no hit the cut has removed (the id
// buffer can still hold it). Otherwise there is no drawn part and the CPU hits decide, as they skip both.
export function drawnPixelPart({hit = null, wireframe = false, passesCuts = () => true} = {}) {
  if (wireframe || !hit?.entity?.partId) return null;
  if (hit.point && !passesCuts(hit.point)) return null;
  return hit.entity.partId;
}
export function rightClickPart({drawnPartId = null, hits = [], opacityOf = () => 1, shown = () => true} = {}) {
  if (drawnPartId && shown(drawnPartId) && opacityOf(drawnPartId) > 0) return drawnPartId;
  // `hits` may be a function, so the CPU ray runs only when the pixel gives no drawn part (review m9: main.js no longer
  // repeats the test above).
  return menuTargetPart(typeof hits === 'function' ? hits() : hits, {opacityOf});
}

// The group itself: Make transparent (no check mark; the slider and the field say where the parts are) and the Opacity
// row ({row: OPACITY_ROW}), with the view its targets give. The row is known by that explicit kind only: a pick hit (a
// Select Other row) also carries an `opacity`, so the field's presence must never make a row the Opacity row.
export function opacityGroupItems({percents = []} = {}) {
  return [
    item('make-transparent', 'Make transparent', true, '', {keepOpen: true}),
    {row: OPACITY_ROW, label: 'Opacity', enabled: true, ...opacityView(percents)},
  ];
}

// Card AS1 item 7: "Select part", the step up from a picked face, edge or point to the part that owns it (a leaf
// component). First in the part group, before Hide; no key. Shift on the row (click or Shift+Enter) adds the part.
export const selectPartItem = () => item('select-part', 'Select part', true);

// Card AS1 item 8 (single-part 4A): in a file with one leaf component Isolate is left out of the menus (not disabled);
// Exit isolate stays so an isolation can always be left.
export const ONE_PART_REASON = 'Only one part in this file.';
export const showsIsolate = ({onePart = false, isolated = false} = {}) => isolated || !onePart;
// A built menu without its Isolate row (the tree row menu, which tree.js builds).
export function withoutIsolate(items = []) {
  return (items || []).filter(row => row?.id !== 'isolate');
}

// On geometry (turn 4 1S-a): Measure and Place Pin; Select part (card AS1), Hide and Isolate; the opacity group (card
// UX4); Fit selection and Normal to; then Select Other (a submenu, with its count) and Show all. Move spot lives in the pin
// menu. `comment` is Comment's own item (comment-controller contextMenuItem). `percents` are the opacity targets' own
// opacities. `selectPart`: the menu was opened on a feature with a part to step up to (never in Component mode).
// `onePart`: the file has one leaf component, so Isolate is left out (card AS1 item 8).
// Wave 3 visual call 2: the menu's header is the drawn part's name (`title`), as the tree row's menu and the ux4-03 still.
export function geometryMenuItems({measureEnabled = false, comment = null, visibleCount = 0, partCount = 0, isolated = false,
  normal = {enabled: false, reason: MENU_REASONS.rightClickFace}, candidateCount = 0, anyHidden = false, hiddenCount = 0, percents = [], title = '',
  selectPart = false, onePart = false} = {}) {
  return [
    ...(title ? [{header: true, label: title}] : []),
    item('measure', 'Measure', measureEnabled),
    ...(comment ? [placePinItem(comment)] : []),
    SEPARATOR,
    ...(selectPart ? [selectPartItem()] : []),
    item('hide', 'Hide', visibleCount > 0),
    ...(showsIsolate({onePart, isolated}) ? [item('isolate', isolated ? 'Exit isolate' : 'Isolate', isolated || partCount > 0)] : []),
    SEPARATOR,
    ...opacityGroupItems({percents}),
    SEPARATOR,
    item('zoom-selection', 'Fit selected', visibleCount > 0),
    item('normal-to', 'Normal to', normal.enabled, normal.reason),
    SEPARATOR,
    item('select-other', 'Select Other', candidateCount > 1, 'No other pickable item here' /* TX1 item 15, row 49 */, {count: candidateCount > 1 ? candidateCount : 0, submenu: true}),
    showAllItem({anyHidden}),
    ...(hiddenCount > 0 ? [item('show', 'Show', true)] : []),
  ];
}

// On empty ground (3J-d, adopted with the selection's actions): the view commands, then, with something selected,
// Measure, Comment, Select part, Hide and Isolate acting on the selection. `selection` is null when nothing is selected,
// else {visibleCount, hiddenCount, measureSeedCount, comment, isolated, selectPart}; `selectPart` when it holds features
// (card AS1: the keyboard menu's step up to their parts). `onePart` leaves Isolate out (card AS1 item 8).
export function groundMenuItems({canFit = true, anyHidden = false, selection = null, normal = {enabled: false, reason: MENU_REASONS.rightClickFace},
  onePart = false} = {}) {
  const visible = selection?.visibleCount || 0;
  const items = [
    item('fit-all', 'Fit all', canFit, MENU_REASONS.noGeometry),
    // Card UX3 (round 3 7A, big alignment 5A and 6C): Default view replaces Home; Standard views (Space) is gone.
    item('view-default', 'Default view', canFit, MENU_REASONS.noGeometry),
    SEPARATOR,
    showAllItem({anyHidden}),
    item('zoom-selection', 'Fit selected', visible > 0, selection ? MENU_REASONS.selectionHidden : MENU_REASONS.nothingSelected),
    item('normal-to', 'Normal to', normal.enabled, normal.reason),
  ];
  if (!selection) return items;
  return [...items, SEPARATOR,
    item('measure', 'Measure', (selection.measureSeedCount || 0) > 0, MENU_REASONS.measureSelection),
    ...(selection.comment ? [placePinItem(selection.comment)] : []),
    ...(selection.selectPart ? [selectPartItem()] : []),
    item('hide', 'Hide', visible > 0, MENU_REASONS.selectionHidden),
    ...(showsIsolate({onePart, isolated: selection.isolated}) ? [item('isolate', selection.isolated ? 'Exit isolate' : 'Isolate', true)] : []),
    ...((selection.hiddenCount || 0) > 0 ? [item('show', 'Show', true)] : []),
  ];
}

// On a pin: menu C (card PN1 item 6; DECISIONS "Pin right-click menu: C, with issue facts"; reverses B1, BEHAVIOUR 8b
// and canvas 1S-b). Pin actions only: the part's Hide, Isolate and Normal to have left it. The issue title, then its
// severity, kind (with its glyph, card 2.49) and spot as chips, then Open issue (Enter), Move spot, Reset head, See inside
// and Hide this pin. Reset head is shown disabled, with no reason, while the head is at rest (coordinator call; gap 31:
// the reason is obvious).
// Card L43 (31.8A): `canMove` false (the host's pin, this person neither its author nor a writer, or the issue closed): no
// Move spot and no Reset head.
export function pinMenuItems({title = 'Pin', severity = 'major', severityLabel = 'Major', kind = 'finding', kindLabel = 'Finding', spot = '',
  moving = false, seeInside = false, headAtRest = true, canMove = true, canRemove = false, removing = false} = {}) {
  const chips = [{id: 'severity', label: severityLabel, severity}, {id: 'kind', label: kindLabel, kind}, ...(spot ? [{id: 'spot', label: spot}] : [])];
  return [
    {header: true, label: title},
    {chips},
    SEPARATOR,
    item('open-issue', 'Open issue', true),
    ...(canMove ? [item('move-spot', 'Move spot', !moving, MENU_REASONS.moveSpot), item('reset-head', 'Reset head', !headAtRest, '')] : []),
    item('see-inside', 'See inside', true, '', {checked: Boolean(seeInside)}),
    item('hide-pin', 'Hide this pin', true),
    // Card 2.32 (47.5): Remove pin, only where the host's pins service offers removePin (never on the lab page), and only
    // for a pin this person may move (as Move spot: hidden otherwise). Off while its removal is on its way.
    ...(canRemove && canMove ? [SEPARATOR, item('remove-pin', 'Remove pin', !removing)] : []),
  ];
}

// GT1a (GT1 right-click menu, as listed): the item menu on a GD&T box: the header (the item's name), Edit, Raise issue,
// Reset position, Copy text, a separator, Delete (⌫ on a Mac, Del elsewhere). Reset position is off with the box at home.
// Card 2.46 (batch-1 R4 13A; calls 4, 11, 34): "Open issues (N)" right after Raise issue while the callout has N open
// issues, with the pin glyph; it does what the mark does. One options bag: later cards add keys to it, never parameters.
// Card 2.51 (batch-1 R2 9B, G8 B; call 4): `moveAnchor` adds "Move anchor" with the Move spot glyph, after "Open issues
// (N)" and before Reset position (main.js passes it wherever Edit shows; phones get no item menu).
// Card 2.52 (batch-1 R3 1B, R4 14A, G7 a3 b2 c4; calls 4, 5, 32): `leaderEnd` (a datum's choice, 'auto' | 'dot' | 'arrow' |
// 'triangle') adds the "Leader end" group after Reset position and before Copy text, a separator on each side: the header,
// then the four rows as radio rows (context-menu.js draws `radio` rows as menuitemradio, a check on the chosen one), Auto
// with its lab tooltip. Datums only: frames, texts, finishes and welds pass none.
export const leaderEndItems = chosen => [SEPARATOR, {header: true, label: DATUM_END_HEADER},
  ...DATUM_END_ROWS.map(row => item('annotation-leader-end', row.name, true, '', {value: row.key, glyph: row.glyph, radio: true, checked: row.key === chosen,
    ...(row.tip ? {tip: row.tip} : {})})), SEPARATOR];
// Card 01a (KYU-275, Q8B): `canDelete` false (no right to edit the file) greys Delete with the reason as its tooltip
// (card 01b: annotate-menu.js's one copy).
export function annotationMenuItems({title = 'Annotation', atHome = false, isMac = false, openIssues = 0, moveAnchor = false, leaderEnd = null, canDelete = true} = {}) {
  return [
    {header: true, label: title},
    item('annotation-edit', 'Edit', true),
    item('annotation-issue', 'Raise issue', true),
    ...(openIssues > 0 ? [item('annotation-open-issues', openIssuesLabel(openIssues), true)] : []),
    ...(moveAnchor ? [item('annotation-move-anchor', 'Move anchor', true)] : []),
    item('annotation-reset', 'Reset position', !atHome),
    ...(leaderEnd ? leaderEndItems(leaderEnd) : []),
    item('annotation-copy', 'Copy text', true),
    SEPARATOR,
    item('annotation-delete', 'Delete', canDelete, '', {shortcut: isMac ? '⌫' : 'Del', ...(canDelete ? {} : {tip: NO_EDIT_RIGHTS})}),
  ];
}

// Card 2.46 (batch-1 R4 13A, D11): the row's words.
export const openIssuesLabel = count => `Open issues (${count})`;

// Card 2.47 (batch-1 G10 A, D11; call 10): the mark's issue list, drawn by context-menu.js in the menus' look at 250 px.
// The header "{N} issues raised from {name}", then one row per open linked issue: its kind glyph in its severity colour
// (context-menu.js draws `issue` with comments-panel.js kindGlyph, as the tiles do), its title (cut with "…") and its
// raiser as the row's meta. Worst severity first, then in the issue list's order (`issues` come in that order, as
// comments.linkedIssues gives them: {id, title, kind, severity, raiser}).
export const issuesListHeader = (count, name) => `${count} issues raised from ${name}`;
// Card 2.47 review fix 3: a row's spoken name in the tiles' own words (comments-panel.js issueTile, IT1 item 8) without the
// spot: "{title}, {Severity} {kind}, raised by {raiser}"; with no raiser, no tail. The glyph says the kind and severity only
// by shape and colour.
export const issueRowName = issue => `${issue.title || ''}, ${severityLabel(issue.severity)} ${kindLabel(issue.kind).toLowerCase()}`
  + (issue.raiser?.name ? `, raised by ${issue.raiser.name}` : '');
const SEVERITY_RANK = Object.freeze({critical: 0, major: 1, minor: 2});
export const worstFirst = (issues = []) => (issues || []).map((issue, index) => ({issue, index}))
  .sort((a, b) => ((SEVERITY_RANK[a.issue.severity] ?? 3) - (SEVERITY_RANK[b.issue.severity] ?? 3)) || a.index - b.index)
  .map(entry => entry.issue);
export function calloutIssuesItems({name = '', issues = []} = {}) {
  const rows = worstFirst(issues);
  return [
    {header: true, label: issuesListHeader(rows.length, name)},
    ...rows.map(issue => ({id: 'callout-issue', label: issue.title || '', pinId: issue.id, enabled: true, issue: {kind: issue.kind, severity: issue.severity},
      ...(issue.raiser?.name ? {meta: issue.raiser.name} : {}), ariaLabel: issueRowName(issue)})),
  ];
}

// A right press within this many CSS px of a pin's spot is a right press on the pin (its foot). It covers the widest pin
// mark with its white halo, rounded up to a half pixel (card H1, mark-shapes.js: the whole-part hexagon reaches 8.6 px,
// the edge dash 8), so 9.
export const PIN_ANCHOR_HIT_PX = PIN_MARK_HIT_PX;

// A right press on a pin opens it and its menu only on a still right-click (card B1 correction round): the press is
// forwarded to the canvas, so a right-drag from a head or anchor pans and never opens the pin. Where the menu event comes
// at the press (macOS, the headless runs) the decision waits for the release; where it comes at the release (Windows) it
// is taken at once. Either way, only a release within CLICK_MOVE_PX of the press opens the pin.
export const stillClick = (press, release) => Boolean(press && release) && Number.isFinite(press.x) && Number.isFinite(release.x)
  && Math.hypot(release.x - press.x, release.y - press.y) <= CLICK_MOVE_PX;
export function pinMenuTiming({rightDown = false, press = null, at = null} = {}) {
  if (rightDown) return 'wait';
  return stillClick(press, at) ? 'open' : 'drop';
}

// The saved pin whose foot is under a client point, nearest first. `markers` is the pin overlay's state.
export function pinAtPoint(markers = [], point = null, radius = PIN_ANCHOR_HIT_PX) {
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
  let best = null;
  for (const marker of markers || []) {
    if (!marker || marker.draft || marker.hidden || !marker.anchor) continue;
    const distance = Math.hypot(marker.anchor.x - point.x, marker.anchor.y - point.y);
    if (distance <= radius && (!best || distance < best.distance)) best = {id: marker.id, distance};
  }
  return best ? best.id : null;
}

// ---------------------------------------------------------------------------------------------------------------
// Card U5: the rows' glyphs, Select Other's rows and where each menu opens (turn 4 1S-a, 1S-b, 1S-d).
// ---------------------------------------------------------------------------------------------------------------

// Each action's glyph, a row-glyphs.js name (turn 4 cad-kit MENUS): an icon on every row. context-menu.js draws the two
// the tool row has no use for (pan for Move spot, seeInside).
export const MENU_GLYPHS = Object.freeze({
  measure: 'measure', comment: 'pin', hide: 'hide', show: 'showAll', isolate: 'isolate', 'zoom-selection': 'zoomSel',
  'normal-to': 'normal', 'select-other': 'auto', 'show-all': 'showAll', 'fit-all': 'fit', 'view-default': 'viewDefault',
  'move-spot': 'pan', 'see-inside': 'seeInside', properties: 'properties',
  // Menu C (card PN1): Open issue with the pin glyph, Reset head with Reset's, Hide this pin with Hide's.
  'open-issue': 'pin', 'reset-head': 'resetView', 'hide-pin': 'hide', 'remove-pin': 'bin',
  // Card UX4: Make transparent with see-through's glyph.
  'make-transparent': 'seeThrough',
  // Card AS1: Select part with the Component mode glyph (the whole part).
  'select-part': 'component',
  // GT1a: the item menu (Edit with the pen, Raise issue with the pin, Reset position with Reset's, Copy text, Delete with the bin).
  'annotation-edit': 'pen', 'annotation-issue': 'pin', 'annotation-reset': 'resetView', 'annotation-copy': 'list', 'annotation-delete': 'bin',
  // Card 2.46 (call 34): Open issues (N) with the pin glyph, as Raise issue.
  'annotation-open-issues': 'pin',
  // Card 2.51 (G8 B): Move anchor with the Move spot glyph.
  'annotation-move-anchor': 'pan',
});
const KIND_GLYPHS = Object.freeze({face: 'face', edge: 'edge', vertex: 'vertex', component: 'component'});
const KIND_WORDS = Object.freeze({face: 'Face', edge: 'Edge', vertex: 'Vertex'});
export const menuGlyph = row => row?.glyph || (row?.id === 'candidate' ? KIND_GLYPHS[row.kind] || 'face' : MENU_GLYPHS[row?.id] || '');

// Select Other's rows (1S-a, TODO 15): nearest first, "Face 3, Bracket" with its kind's glyph and "2 of 3", never an
// internal path. `hits` come ordered and without repeats (selection.openCandidates). Under Component, one row per
// component (`componentOf(partId)`, so a component of several parts is one row), its nearest hit, named by it.
// `partName(partId)` is the readable name of the part's component.
export function selectOtherRows(hits = [], {component = false, partName = () => 'Part', componentOf = partId => partId} = {}) {
  const seen = new Set();
  const kept = (hits || []).filter(hit => {
    if (!hit?.entity) return false;
    if (!component) return true;
    const key = componentOf(hit.entity.partId) ?? hit.entity.partId;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return kept.map((hit, index) => {
    const name = partName(hit.entity.partId) || 'Part';
    const word = KIND_WORDS[hit.entity.kind];
    const label = component || !word ? name : `${word} ${hit.entity.index + 1}, ${name}`;
    return {...hit, id: 'candidate', kind: component ? 'component' : hit.entity.kind, label, meta: `${index + 1} of ${kept.length}`, enabled: true};
  });
}

const clamp = (value, low, high) => Math.max(low, Math.min(value, Math.max(low, high)));
const overlapsX = (a, b) => a.left < b.right && b.left < a.right;
// The lowest a menu spanning [left, left + width] may reach: the viewport, less the margin, and above any rect it could
// run into (the pill, 1S-d "it stays above the pill"): one below the point, or one it would cover when it flips up from a
// point under it (a phone's ground reaches below the pill).
function bottomLimit({left, width, height = 0, fromY, viewport, margin, avoid, gap}) {
  let limit = viewport.height - margin;
  for (const rect of avoid || []) {
    if (!rect || !(rect.width > 0 || rect.right > rect.left)) continue;
    if (overlapsX({left, right: left + width}, rect) && rect.bottom > fromY - height) limit = Math.min(limit, rect.top - gap);
  }
  return limit;
}

// A menu at a point (1S-d): its top-left corner at the point. Near the right edge it flips left (its right edge at the
// point); near the bottom it flips up (its bottom at the point, or above the pill when the pill is higher). Near both,
// its bottom-right corner sits at the point. A side with no room either way is clamped on screen.
// `keep` is a side the menu already opened on ("up-left" etc., from a placement): placed again (a row settled), it keeps
// that side while it still fits, and flips only when it no longer does (U5 visual check 1).
export function menuPlacement({x, y, menu, viewport, margin = 8, gap = 8, avoid = [], keep = ''}) {
  const w = menu.width, h = menu.height;
  const fitsRight = x + w + margin <= viewport.width, fitsLeft = x - w >= margin;
  let left, flipX = false;
  if (fitsLeft && (!fitsRight || /left$/.test(keep))) { left = x - w; flipX = true; }
  else if (fitsRight) left = Math.max(margin, x);
  else left = clamp(x, margin, viewport.width - w - margin);
  const limit = bottomLimit({left, width: w, height: h, fromY: y, viewport, margin, avoid, gap});
  const upTop = Math.min(y, limit) - h;
  const fitsDown = y + h <= limit, fitsUp = upTop >= margin;
  let top, flipY = false;
  if (fitsDown && !(/^up/.test(keep) && fitsUp)) top = Math.max(margin, y);
  else { top = clamp(upTop, margin, limit - h); flipY = true; }
  return {x: left, y: top, side: `${flipY ? 'up' : 'down'}-${flipX ? 'left' : 'right'}`};
}

// The lowest a menu opening above a box may reach: the box's top, raised above any rect it overlaps across that reaches
// into the menu's space there (the pill between the menu and the head; code review 2). A rect far above, clear of that
// space, is not in the way. Raised again while another rect then reaches into the new space.
function aboveLimit({left, width, top, height, gap, avoid = []}) {
  let limit = top;
  for (let moved = true; moved;) {
    moved = false;
    for (const rect of avoid || []) {
      if (!rect || !(rect.width > 0 || rect.right > rect.left) || !overlapsX({left, right: left + width}, rect)) continue;
      if (rect.top < limit && rect.bottom > limit - gap - height) { limit = rect.top; moved = true; }
    }
  }
  return limit;
}

// The pin menu (1S-b, checkpoint 2 gap 4): right of the head, clear of the head and of its foot, its top level with the
// head's. With no room on the right it opens left of both; with no room either side (a phone), under them, else above.
// `head` is the head's client rect, `foot` the spot {x, y}; `footRadius` the foot's reach (PIN_ANCHOR_HIT_PX).
export function pinMenuPlacement({head, foot = null, menu, viewport, margin = 8, gap = 8, footRadius = PIN_ANCHOR_HIT_PX, avoid = []}) {
  const box = {left: head.left, right: head.right, top: head.top, bottom: head.bottom};
  if (foot && Number.isFinite(foot.x) && Number.isFinite(foot.y)) {
    box.left = Math.min(box.left, foot.x - footRadius); box.right = Math.max(box.right, foot.x + footRadius);
    box.top = Math.min(box.top, foot.y - footRadius); box.bottom = Math.max(box.bottom, foot.y + footRadius);
  }
  const w = menu.width, h = menu.height;
  const beside = (left, side) => {
    const limit = bottomLimit({left, width: w, height: h, fromY: head.top, viewport, margin, avoid, gap});
    return {x: left, y: clamp(head.top, margin, limit - h), side};
  };
  if (box.right + gap + w + margin <= viewport.width) return beside(box.right + gap, 'right');
  if (box.left - gap - w >= margin) return beside(box.left - gap - w, 'left');
  const x = clamp(head.left, margin, viewport.width - w - margin);
  const limit = bottomLimit({left: x, width: w, height: h, fromY: box.bottom, viewport, margin, avoid, gap});
  if (box.bottom + gap + h <= limit) return {x, y: box.bottom + gap, side: 'below'};
  // Above: the menu's lowest point is the head box's top, or the top of a pill it overlaps across that sits higher (U5
  // recheck N1: a phone sheet can push the pill up over the head).
  const above = aboveLimit({left: x, width: w, top: box.top, height: h, gap, avoid});
  if (above - gap - h >= margin) return {x, y: above - gap - h, side: 'above'};
  return {x, y: clamp(box.bottom + gap, margin, limit - h), side: 'clamped'};
}

// Select Other's submenu (1S-a): beside its row, on the side away from the preview (the stack under the right-click
// point), so the dashed preview stays in view; the other side when that one has no room; over the menu, kept on
// screen, when neither has (a phone). `menu` and `row` are client rects; `preview` the right-click point.
export function submenuPlacement({menu, row, sub, viewport, preview = null, margin = 8, gap = 4, avoid = []}) {
  const w = sub.width, h = sub.height;
  const rightX = menu.right + gap, leftX = menu.left - gap - w;
  const fitsRight = rightX + w + margin <= viewport.width, fitsLeft = leftX >= margin;
  const centre = (menu.left + menu.right) / 2;
  const away = preview && Number.isFinite(preview.x) && preview.x > centre ? 'left' : 'right';
  let side = away === 'right' ? (fitsRight ? 'right' : fitsLeft ? 'left' : 'over') : (fitsLeft ? 'left' : fitsRight ? 'right' : 'over');
  const x = side === 'right' ? rightX : side === 'left' ? leftX : clamp(menu.left + 24, margin, viewport.width - w - margin);
  const top = side === 'over' ? row.bottom : row.top - 4;
  const limit = bottomLimit({left: x, width: w, height: h, fromY: top, viewport, margin, avoid, gap: 8});
  return {x, y: clamp(top, margin, limit - h), side};
}

// ---------------------------------------------------------------------------------------------------------------
// view-cube-axes G5b (design.md 3, Menu; spec view-cube "Cube Settings" and "Size"; picked/live/final.js items()): Cube
// Settings, opened from the cube's box. Default view (Shift+7), Fit all (F) | Up axis and Front (their value before the
// chevron, each a list), Reset up and front | Navigation arrows and X, Y, Z arrows ("On"), the Size block | Projection
// (Ortho | Persp., the menu stays open). Default view and Fit all run as the ground menu's rows.
// ---------------------------------------------------------------------------------------------------------------

// Why Up axis, Front and Reset up and front are greyed: the person cannot edit the file (302-menu-view-only), or the
// orientation failed to load (they may edit, but the viewer never saves over a value it has not seen).
export const CUBE_MENU_REASONS = Object.freeze({
  viewOnly: 'Only people who can edit this file',
  unknown: "Couldn't load the orientation",
});
// An axis as the menus write it, with the typographic minus ("\u2212Y").
export const axisLabel = axis => String(axis ?? '').replace('-', '\u2212');
// The Size value: the wanted size, and the size it is drawn at when the cap stops it ("150% (fits at 145%)"). `value` is
// the slider's (-1 to 1: 50% to 150%, 100% in the middle); `cap` the largest factor the stage allows (view-cube.js cubeBox).
export function cubeSizeText(value, cap = Infinity) {
  const v = Math.max(-1, Math.min(1, Number(value) || 0));
  const want = 1 + 0.5 * v;
  const drawn = Number.isFinite(cap) && cap > 0 ? Math.min(want, cap) : want;
  const pct = factor => `${Math.round(factor * 100)}%`;
  return drawn < want - 1e-6 ? `${pct(want)} (fits at ${pct(drawn)})` : pct(want);
}

// `orientation` {up, front}; `editable` whether the person may change it here; `reason` why not (CUBE_MENU_REASONS, or ''
// while it is not known yet); `arrows`, `axes` the person's switches; `size` the slider value and `cap` the stage's cap (a
// number or a function read as the value moves); `ortho` the projection on screen; `canFit` a model is shown. `phone`: the
// phone sheet, which has no Navigation arrows row (a phone draws no arrows; checkpoint 4 fix 5, the setting is kept).
export function cubeMenuItems({orientation = DEFAULT_ORIENTATION, editable = false, reason = '', arrows = true, axes = true, size = 0,
  cap = Infinity, ortho = true, canFit = true, phone = false} = {}) {
  const {up, front} = orientation;
  const atDefault = up === DEFAULT_ORIENTATION.up && front === DEFAULT_ORIENTATION.front;
  const why = editable ? {} : {reason: reason || ''};
  return [
    {header: true, label: 'Cube Settings'},
    item('view-default', 'Default view', canFit, MENU_REASONS.noGeometry),
    item('fit-all', 'Fit all', canFit, MENU_REASONS.noGeometry),
    SEPARATOR,
    {id: 'cube-up', label: 'Up axis', glyph: 'upAxis', valueText: axisLabel(up), submenu: true, enabled: editable, ...why},
    {id: 'cube-front', label: 'Front', glyph: 'viewFront', valueText: axisLabel(front), submenu: true, enabled: editable, ...why},
    // Greyed with no reason at the default (nothing to reset) and when the orientation failed to load (only Up axis and
    // Front carry that reason, review fix 12); view-only, the same reason as Up axis and Front (302-menu-view-only).
    {id: 'cube-reset-orientation', label: 'Reset up and front', glyph: 'resetView', enabled: editable && !atDefault,
      ...(!editable && reason === CUBE_MENU_REASONS.viewOnly ? why : {})},
    SEPARATOR,
    ...(phone ? [] : [{id: 'cube-arrows', label: 'Navigation arrows', glyph: 'navArrows', enabled: true, checked: Boolean(arrows)}]),
    {id: 'cube-axes', label: 'X, Y, Z arrows', glyph: 'iso', enabled: true, checked: Boolean(axes)},
    {row: BLOCK_ROW, id: 'cube-size', label: 'Size', glyph: 'cubeSize', value: Math.max(-1, Math.min(1, Number(size) || 0)), min: -1, max: 1, step: 0.05,
      resetValue: 0, rangeLabel: 'Cube size', text: value => cubeSizeText(value, typeof cap === 'function' ? cap() : cap)},
    SEPARATOR,
    {row: SWITCH_ROW, id: 'cube-projection', label: 'Projection', glyph: 'ortho', enabled: canFit,
      segments: [{value: 'ortho', label: 'Ortho'}, {value: 'persp', label: 'Persp.'}], selected: ortho ? 'ortho' : 'persp'},
  ];
}

// Up axis's list (all six) or Front's (the four square to Up), each row its axis dot, the default marked "(default)" and the
// chosen one checked. A pick runs onAction with the row's `value`.
export function cubeAxisList(which, orientation = DEFAULT_ORIENTATION) {
  const up = which === 'up';
  const axes = up ? AXES : frontsFor(orientation.up);
  const chosen = up ? orientation.up : orientation.front;
  const fallback = up ? DEFAULT_ORIENTATION.up : DEFAULT_FRONT[orientation.up];
  const label = up ? 'Up axis' : 'Front';
  return {label, heading: label, items: axes.map(axis => ({id: up ? 'cube-up-axis' : 'cube-front-axis', value: axis, glyph: `axis${axis[1]}`,
    label: `${axisLabel(axis)}${axis === fallback ? ' (default)' : ''}`, radio: true, checked: axis === chosen, enabled: true}))};
}
