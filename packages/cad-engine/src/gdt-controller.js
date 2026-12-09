// Card GT1a build 5, 6, 9, 11 and 12: GT1's controller. It owns the type the split shows, arming and the one placing toast,
// the draft (a new item or an edit) and its bar, the bar menus on K1's close layer, Done and Cancel, dragging results, Move
// anchor (card 2.51), Delete, Reset position, Copy text, Raise issue, the lit item from the list, and the store. Every
// committed change is one lab Undo step, recorded right after its store write (lab.recordStep); a cancelled draft or edit
// and an Escape mid-drag record nothing.
//
// main.js hands the lab in through `lab` and asks: `placing` (the toast; the click and hover path route to placeFromHover),
// `barOpen` (the row's Undo and Redo are off), `menuOpen`, `editOpen`, the Escape rungs, `onKey` (Delete and Backspace),
// `overlayItems()` (what the overlay draws) and `inspectionItems()` / `restore(items)` (the snapshot's `annotations`).
import {buildAnnotation, copyText, DATUM_ENDS, datumEndOf, datumInUseMessage, datumLettersOf, datumUseCount, editedAnnotation, featureText, issueTitle, itemName, newContent,
  normalizeAnnotation, normalizeGdt, reanchoredAnnotation, MAX_FINISH_LINES, setRowSymbol, addFrameRow, removeFrameRow, cleanDatumCell, cleanDatumLetter, TEXT_MAX, TYPE_LABELS,
  validate, withBoxOffset, zoneFromTyped} from './annotation-model.js';
import {createAnnotationStore} from './annotation-store.js';
import {escapeFocusKind} from './escape-priority.js';
import {barModel} from './gdt-bars.js';
import {cleanName, commentTarget} from './pin-model.js';

// The types this merge places (GT1b adds 'finish' and 'weld').
// GT1b: surface finish and weld join.
export const PLACEABLE_TYPES = Object.freeze(['gdt', 'datum', 'text', 'finish', 'weld']);
export const TOASTS = Object.freeze({gdt: 'Click a face, edge or hole', datum: 'Click a face, edge or hole', text: 'Click where the text points',
  finish: 'Click a face, edge or hole', weld: 'Click the joint edge'});
export const STATUS = Object.freeze({
  phone: 'GD&T is not available on a phone.',
  saved: name => `${name} saved.`,
  // Wave 7 fix review m3 (DECISIONS "Wave 7 fix review calls"): a draft stays drawn while its bar is open, even when its
  // part is hidden mid-edit; saving it then says why it leaves the model.
  savedHidden: name => `${name} saved. Its part is hidden.`,
  // Review m4: the pin's words when opening it shows its part again (comment-controller.js).
  shownAgain: part => `Shown again: ${part}.`,
  deleted: name => `${name} deleted.`,
  copied: 'Copied',
  reset: name => `${name} back at its standard place.`,
  off: 'GD&T off.',
  cancelled: 'Discarded.',
  // Review M6 and Minor 7.
  storage: 'Browser storage is off. GD&T items last until the page closes.',
  copyFailed: 'Could not copy. The browser refused the clipboard.',
  // Card 2.53 (batch-1 R4 17B, R6 12A): a paste that would take a text past TEXT_MAX is refused whole, in yellow.
  pasteRefused: `Text callouts hold up to ${TEXT_MAX} characters. The paste was not added.`,
});
// Card 2.53: where a text's caret goes (the box on the model, or the bar's field).
export const TEXT_BOX_FIELD = '#annotation-overlay .annotation-box.is-draft .annotation-text-input';
export const TEXT_BAR_FIELD = '#gdt-bars [data-focus="text"]';
// Review M5: one committed GT1 change is one Undo step. A transaction left open by another control (an Explode slider
// pressed without a move) is closed first: finished when it changed something, cancelled when it did not, so the step is
// never merged into it or lost with it.
export function commitStep(inspection, snapshot, kind = 'annotation') {
  if (inspection.inTransaction) { if (inspection.dirty) inspection.finish(); else inspection.cancel(); }
  return inspection.change(snapshot, kind);
}

// Card 2.10a (7.3b): an item's id is a uuid even where randomUUID is missing (the API takes uuids only): a version 4 uuid
// from getRandomValues, else from Math.random.
export function fallbackUuid(random = globalThis.crypto?.getRandomValues ? bytes => globalThis.crypto.getRandomValues(bytes) : bytes => bytes.map(() => Math.floor(Math.random() * 256))) {
  const bytes = random(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
const newId = () => globalThis.crypto?.randomUUID?.() || fallbackUuid();
const clone = value => structuredClone(value);

// A hover target (main.js computeHover, an entity snap) as the pick a spot is built from, the pin's rule (commentTarget in
// Auto: an endpoint is its vertex, a circle centre its edge's centre). Null for a whole part or anything else.
export function pickFromHover(target) {
  if (target?.kind !== 'entity' || !target.snap) return null;
  const picked = commentTarget({kind: target.snap.kind, entity: target.snap.entity, via: target.snap.via}, 'auto');
  const point = target.snap.sourcePoint;
  if (!picked || !Array.isArray(point) || point.length !== 3) return null;
  return {...picked, partId: target.partId, faceIndex: picked.target === 'face' ? picked.entity.index : null, sourcePoint: [...point]};
}
// Card 2.51 (batch-1 G8 B; call 21): the ghost end Move anchor draws at the spot under the cursor: a dot over a face, the
// filled arrow over an edge, a vertex or a hole's centre, whatever the callout (never the datum triangle); none over a whole
// part or nothing. `world` is the snap's point on the model as drawn (explode included).
export function anchorGhostFor(target) {
  const pick = pickFromHover(target);
  const point = target?.snap?.point;
  if (!pick || !Array.isArray(point) || point.length !== 3 || !point.every(Number.isFinite)) return null;
  return {world: [...point], end: pick.target === 'face' ? 'dot' : 'filled'};
}
// Card 2.51 (G8 B, the pin's Move spot line reworded; call 10): the tool line while Move anchor runs.
export const anchorMoveLine = name => `Move anchor: click the new spot for ${name}`;
// An item's anchor as a pick (Raise issue places the pin on the same feature, the handle's revert).
export function pickFromRecord(record) {
  const anchor = record?.anchor;
  if (!anchor) return null;
  return {target: anchor.target, snap: anchor.snap, entity: anchor.entity ? {...anchor.entity} : null, partId: anchor.partId,
    faceIndex: anchor.target === 'face' && anchor.entity ? anchor.entity.index : null, sourcePoint: [record.position.x, record.position.y, record.position.z]};
}

// Card 2.53 (batch-1 R1 14A): a click outside the typed text's box and the bar ends the typing as Done. The press is read
// on its way down (main.js, document capture) and the click on its way down too, before the control under it acts: a
// primary press outside the text's box (`inside(target)`: the box, the bars slot) with no menu or question open (that
// press only closes them), then a click within `threshold` px of it (an orbit or a drag is no click; a keyboard click has
// no press). When Done asks before deleting an emptied text, the click goes no further (the question is answered alone).
// Card 2.53 review fix 4 (call 5, K1): a click the close layer swallowed (a press on the model that only closed a menu;
// dismiss.js runs first and prevents its click) does not end the typing; a press on a control that closed a menu still
// acts, so it ends the typing as Done.
// Card 2.53 review fix 1: any press outside that did not end the typing (an orbit, a pan, a right press) gives the caret
// back once released, on the next task (`later`, after K1's right-release menu opens): unless the typing ended or asks,
// a menu is open (a still right click keeps its menu), or focus went into the box, the bar, the question or another text
// field (`focused()`).
export function createTextOutside({gdt, inside = () => false, menuOpen = () => false, threshold = 4, later = run => setTimeout(run, 0), focused = () => null} = {}) {
  let press = null;
  let held = false;
  function giveBack() {
    const now = gdt();
    if (!now?.textEditOpen || now.asking || menuOpen()) return false;
    const active = focused();
    if (inside(active) || escapeFocusKind(active) === 'text-entry') return false;
    now.refocus?.();
    return true;
  }
  return {
    down(event) {
      press = null;
      held = false;
      if (!event || !gdt()?.textEditOpen || gdt().asking || inside(event.target)) return;
      held = true;
      if (event.button !== 0 || menuOpen()) return;
      press = {x: event.clientX, y: event.clientY};
    },
    up() {
      if (!held) return;
      held = false;
      later(() => giveBack());
    },
    click(event) {
      const was = press;
      press = null;
      if (!was || !event?.detail || event.defaultPrevented || !gdt()?.textEditOpen) return false;
      if (Math.hypot(event.clientX - was.x, event.clientY - was.y) > threshold) return false;
      gdt().done();
      if (gdt()?.asking) { event.preventDefault(); event.stopPropagation(); }
      return true;
    },
    giveBack,
  };
}

// `lab` (main.js):
//   doc, loaded(), phone(), units(), standard(), shown(record), raiser(), setStatus(text), emit(name, detail), sync()
//   render() (the overlay), dismiss, endOtherTools(), draftOpen(), guardDraftLoss(run), leaveAnnotate(), closeDropdown()
//   seedPick() (one selected feature as a pick, or null), spotFor(pick) (a pin draft: position, normal, anchor)
//   featureOfSize(record) (a circle centre or a curved face), recordStep(), turnTo(record), raiseIssue(pick, title, calloutId),
//   copy(text), listChanged(), askDelete(item), askEmptied(item) (card 2.53: the confirm before an emptied text goes; a
//   promise of true for Delete), questionGone() (card 2.53 review fix 3: the edit it asks about ended another way)
//   Card 2.51: followAnchor(item, spot) (comment-controller.js: moves the callout's linked pins that sit on its old anchor,
//   returns [{id, before, after}]), recordStep({pins}) (those pins folded into the step)
export function createGdtController(lab) {
  const store = createAnnotationStore({...lab.storeOptions, onFailure: () => lab.setStatus(STATUS.storage), onExternalChange: () => external()});
  // Review M6: while the browser refuses storage, every save says so (a saved line would hide it at once).
  const say = text => lab.setStatus(store.degraded ? `${text} ${STATUS.storage}` : text);
  const snapshotOf = record => JSON.stringify(record);
  let items = [];
  let type = 'gdt';
  let placing = null; // the type being placed while the toast shows
  let draft = null; // {record, mode: 'new'|'edit', editId, editRow}
  let aside = null; // a frame kept aside while its "New datum on the model" is placed: {draft, row, cell}
  let menu = null;
  let menuLayer = null;
  let selectedId = null;
  let litId = null;
  let dragging = null;
  let bars = null;
  // Card 2.51 (batch-1 R2 9B, G8 B): Move anchor running on this saved item, {id}, or null. The next click on a face, edge,
  // vertex or centre is its new anchor (main.js routes it, as the pin's Move spot); Escape or Stop moving keeps the old one.
  let anchorMove = null;

  const refresh = () => { items = store.list(); };
  // Review Minor 8: another tab changed this model's items: take them, and drop an edit whose item went.
  // GT1b review Minor 4: a frame kept aside by "New datum on the model" that ends without the user's Escape or Cancel says
  // Discarded. (the same words as a dropped draft); it ends only when its own item goes, never on another item's removal.
  function dropAside() {
    if (!aside) return false;
    aside = null;
    lab.setStatus(STATUS.cancelled);
    return true;
  }
  const asideItemGone = () => aside?.draft.mode === 'edit' && !byId(aside.draft.editId);
  // Card 2.53 review fix 3: the empty-text question open while its edit ends another way (a phone width, a restore,
  // another model, arming a tool) is told to close (main.js questionGone); its late answer then does nothing.
  function endQuestion() {
    if (!draft?.asking) return;
    draft.asking = false;
    try { lab.questionGone?.(); } catch (error) { (globalThis.reportError || console.error)(error); }
  }
  function external() {
    refresh();
    if (draft?.mode === 'edit' && !byId(draft.editId)) { endQuestion(); draft = null; menu = null; }
    if (asideItemGone()) dropAside();
    // Card 2.50: the ring follows the selection and the lit item, so an item that went takes them along, as restore() does
    // (the same id coming back later is not selected).
    if (selectedId && selectedId !== 'draft' && !byId(selectedId)) selectedId = null;
    if (litId && !byId(litId)) litId = null;
    // Card 2.51: a Move anchor whose item went (another tab, the host) ends; a change to it keeps the move.
    if (anchorMove && !byId(anchorMove.id)) endAnchorMove();
    lab.external?.();
    render();
    lab.listChanged();
    lab.emit('gdtexternal', {count: items.length});
  }
  const byId = id => items.find(item => item.id === id) || null;
  // Card 01a (KYU-275): the person may edit this file (the host's live `canEdit()`; a host without one: yes). Without the
  // right the list's Edit and Delete, the bar's bin and the Delete key do nothing.
  const canEdit = () => { try { return lab.canEdit?.() !== false; } catch (error) { (globalThis.reportError || console.error)(error); return true; } };
  // Card 01a (KYU-275): the edited item as Done would save it (the stored item with the draft's spot, content, leader and
  // standard), and whether it differs from the stored one by done()'s compare (updatedAt aside).
  function editedFromDraft(stored, now = new Date()) {
    return stored ? editedAnnotation({...stored, boxOffset3d: draft.record.boxOffset3d, anchor: draft.record.anchor, position: draft.record.position,
      normal: draft.record.normal}, {content: draft.record[draft.record.type], leader: draft.record.leader, standard: draft.record.standard}, now) : null;
  }
  function editChanged() {
    if (!draft || draft.mode !== 'edit') return false;
    const stored = byId(draft.editId);
    if (!stored) return false;
    const edited = editedFromDraft(stored);
    return !edited || snapshotOf({...edited, updatedAt: stored.updatedAt}) !== snapshotOf(stored);
  }
  // Card 01a (KYU-275): what leaving asks about: a new draft, a frame kept aside, or an edit that changed something. The
  // host's dirty flag is read at the lab's sync, so a change that flips it syncs once.
  const leaveAsks = () => Boolean(aside) || draft?.mode === 'new' || editChanged();
  let askedBefore = false;
  function followDirty() {
    const now = leaveAsks();
    if (now === askedBefore) return;
    askedBefore = now;
    lab.sync();
  }
  const context = () => ({datumLetters: datumLettersOf(items, draft?.mode === 'edit' ? draft.editId : null), featureOfSize: draft ? lab.featureOfSize(draft.record) : null});
  const validation = () => draft ? validate(draft.record, context()) : {block: true, message: null, warnings: []};

  // ---- the bar ----
  function barView() {
    if (!draft || lab.phone()) return {shown: false};
    const record = draft.record;
    const checked = validation();
    const datums = items.filter(item => item.type === 'datum').map(item => ({letter: item.datum.letter, feature: featureText(item)}));
    // Card 01a (KYU-275): `saved` (an edit, never a first draft) puts the bin after Cancel; `canEdit` false greys it.
    return {shown: true, record, editRow: draft.editRow, menu, standard: record.standard, units: lab.units(), datums, caret: draft.caret || null, saved: draft.mode === 'edit', canEdit: canEdit(),
      usedLetters: datumLettersOf(items, draft.mode === 'edit' ? draft.editId : null), validation: checked,
      model: barModel(record, {editRow: draft.editRow, editSide: draft.editSide || 'arrow', validation: checked})};
  }
  function render() {
    bars?.render(barView());
    syncMenuLayer();
    lab.stage?.classList.toggle('gt-placing', Boolean(placing));
    // Card 2.51: Move anchor's stage class (the cross cursor; the boxes take no input), as placing's.
    lab.stage?.classList.toggle('xa-anchoring', Boolean(anchorMove));
    lab.render();
  }

  function syncMenuLayer() {
    if (!menu || !draft) { if (menuLayer?.open) menuLayer.release(); menuLayer = null; if (!draft) menu = null; return; }
    if (menuLayer?.open) return;
    menuLayer = lab.dismiss?.openLayer(lab.doc.querySelector('#gdt-bars'), {kind: 'dropdown', key: 'gdt-bar',
      opener: () => [bars?.openMenuButton].filter(Boolean),
      parts: () => [bars?.openMenu?.parentElement].filter(Boolean),
      onClose: () => { menuLayer = null; menu = null; render(); }}) || null;
  }
  function setMenu(key) {
    const next = menu === key ? null : key;
    if (menuLayer?.open) menuLayer.release();
    menuLayer = null;
    menu = next;
    const row = /^(?:sym|mod|d)(\d)/.exec(key || '');
    if (row && draft) draft.editRow = Number(row[1]);
    const side = /^w-(?:type|cf)-(arrow|other)$/.exec(key || '');
    if (side && draft) draft.editSide = side[1];
    render();
  }
  function closeMenu(reason = 'program') {
    if (!menu) return false;
    if (menuLayer?.open) { menuLayer.close(reason); return true; }
    menu = null;
    render();
    return true;
  }

  // ---- the draft's edits (typing changes the preview, the warning line and Done in place) ----
  function setRecord(next) {
    const clean = normalizeAnnotation({...next, id: draft.record.id});
    if (clean) draft.record = clean;
    else draft.record = {...next};
  }
  function change(edit) {
    if (!draft) return;
    const record = draft.record;
    const gdt = record.gdt ? clone(record.gdt) : null;
    const row = gdt?.rows?.[edit.row ?? 0];
    switch (edit.kind) {
      case 'sym': setRecord({...record, gdt: setRowSymbol(gdt, edit.row, edit.value)}); break;
      case 'dia': row.dia = !row.dia; setRecord({...record, gdt}); break;
      case 'val': row.val = String(edit.value ?? '').trim(); setRecord({...record, gdt}); break;
      case 'mod': row.mod = edit.value || ''; setRecord({...record, gdt}); break;
      case 'ext': row.ext[edit.key] = row.ext[edit.key] ? false : true; setRecord({...record, gdt}); break;
      case 'proj': row.ext.P = zoneFromTyped(edit.value); setRecord({...record, gdt}); break;
      case 'datum': row.datums[edit.cell] = edit.value || ''; if (!edit.value) row.datumMods[edit.cell] = ''; setRecord({...record, gdt}); break;
      case 'common': { const cell = cleanDatumCell(edit.value); if (cell || !String(edit.value || '').trim()) { row.datums[edit.cell] = cell; setRecord({...record, gdt}); } break; }
      case 'datum-mod': row.datumMods[edit.cell] = edit.value || ''; setRecord({...record, gdt}); break;
      case 'add-row': setRecord({...record, gdt: addFrameRow(gdt)}); draft.editRow = 1; break;
      case 'remove-row': setRecord({...record, gdt: removeFrameRow(gdt, edit.row)}); draft.editRow = 0; break;
      case 'letter': setRecord({...record, datum: {letter: edit.value}}); break;
      case 'letter-typed': { const letter = cleanDatumLetter(edit.value); if (letter) setRecord({...record, datum: {letter}}); break; }
      case 'text': setRecord({...record, text: {...record.text, text: String(edit.value ?? '')}}); break;
      case 'style': setRecord({...record, text: {...record.text, style: edit.value}}); break;
      case 'size': setRecord({...record, text: {...record.text, size: edit.value}}); break;
      case 'bold': setRecord({...record, text: {...record.text, bold: !record.text.bold}}); break;
      case 'leader': setRecord({...record, leader: {...record.leader, enabled: !record.leader.enabled}}); break;
      case 'end': setRecord({...record, leader: {...record.leader, end: edit.value}}); break;
      // Card 2.52: the datum's Leader end (the bar's dropdown); saved with Done, as the rest of the bar.
      case 'datum-end': if (record.type === 'datum' && DATUM_ENDS.includes(edit.value)) setRecord({...record, leader: {...record.leader, end: edit.value}}); break;
      default: if (!changeSymbol(edit)) return;
    }
    lab.emit('gdtdraft', {kind: edit.kind});
    render();
    followDirty();
  }
  // GT1b: the surface finish and weld controls.
  function changeSymbol(edit) {
    const record = draft.record;
    if (record.type === 'finish') {
      const f = clone(record.finish);
      const line = f.lines[edit.line ?? 0];
      switch (edit.kind) {
        case 'fin-removal': f.removal = edit.value; break;
        case 'fin-param': line.param = edit.value; break;
        case 'fin-value': line.value = String(edit.value ?? '').trim(); break;
        case 'fin-add-line': if (f.lines.length < MAX_FINISH_LINES) f.lines.push({param: 'Rz', value: ''}); break;
        case 'fin-remove-line': f.lines.splice(edit.line, 1); break;
        case 'fin-process': f.process = String(edit.value ?? ''); break;
        case 'fin-process-pick': f.process = edit.value; break;
        case 'fin-process-custom': f.process = ''; break;
        case 'fin-lay': f.lay = edit.value || ''; break;
        case 'fin-around': f.allAround = !f.allAround; break;
        case 'fin-show-process': f.showProcess = !f.showProcess; break;
        case 'fin-show-around': f.showAllAround = !f.showAllAround; break;
        case 'fin-standard': f.standard = edit.value; setRecord({...record, standard: edit.value, finish: f}); return true;
        default: return false;
      }
      setRecord({...record, finish: f});
      return true;
    }
    if (record.type === 'weld') {
      const w = clone(record.weld);
      const sideOf = side => side === 'other' ? w.other : w.arrow;
      switch (edit.kind) {
        case 'w-type': { const side = sideOf(edit.side); if (!side) return false; side.type = edit.value; if (w.same && edit.side === 'arrow' && w.other) w.other = clone(w.arrow); break; }
        case 'w-field': { const side = sideOf(edit.side); if (!side) return false; side.fields[edit.key] = String(edit.value ?? ''); if (w.same && edit.side === 'arrow' && w.other) w.other = clone(w.arrow); break; }
        case 'w-contour': { const side = sideOf(edit.side); if (!side) return false; side.contour = edit.value; if (w.same && w.other) w.other = clone(w.arrow); break; }
        case 'w-finish': { const side = sideOf(edit.side); if (!side) return false; side.finish = edit.value || ''; if (w.same && w.other) w.other = clone(w.arrow); break; }
        case 'w-add-other': w.other = clone(w.arrow); draft.editSide = 'other'; break;
        case 'w-remove-other': w.other = null; w.same = false; draft.editSide = 'arrow'; break;
        case 'w-same': w.same = !w.same; if (w.same && w.other) w.other = clone(w.arrow); break;
        case 'w-units': w.units = edit.value; break;
        case 'w-around': w.allAround = !w.allAround; break;
        case 'w-field-weld': w.fieldWeld = !w.fieldWeld; break;
        case 'w-show': w.show[edit.value] = !w.show[edit.value]; break;
        case 'w-tail': w.tail = String(edit.value ?? ''); break;
        case 'w-tail-pick': w.tail = edit.value; break;
        case 'w-tail-custom': w.tail = ''; break;
        case 'w-flip': w.flip = !w.flip; break;
        default: return false;
      }
      setRecord({...record, weld: w});
      return true;
    }
    return false;
  }
  function focusSide(side) {
    if (!draft || draft.record.type !== 'weld' || draft.editSide === side || (side === 'other' && !draft.record.weld.other)) return;
    draft.editSide = side;
    render();
  }
  function focusRow(row) {
    if (!draft || draft.record.type !== 'gdt' || draft.editRow === row) return;
    draft.editRow = row;
    render();
  }

  // ---- arming and placing ----
  function arm(next = type) {
    if (lab.phone()) { lab.setStatus(STATUS.phone); return false; }
    if (!PLACEABLE_TYPES.includes(next)) return false;
    // A frame kept aside goes with this arming, whether the draft's cancel drops it (a datum draft over it) or dropAside
    // does (fix-round review, Minor 1): read before either.
    const discarded = Boolean(aside);
    if (draft) cancel({silent: true});
    dropAside();
    endAnchorMove();
    lab.leaveAnnotate();
    lab.endOtherTools();
    lab.closeDropdown();
    type = next;
    litId = null;
    // One selected face, edge, vertex or centre is the anchor at once (select first): no toast.
    const seeded = lab.seedPick();
    const spot = seeded ? lab.spotFor(seeded) : null;
    if (spot) { placing = null; startDraft(spot); lab.emit('gdtarmed', {type, seeded: true}); lab.sync(); return true; }
    placing = type;
    // Arming ends the current message first, as Place Pin's arming does (the toast shows at once). A frame this arming
    // dropped says Discarded. after that, so the line is not lost with the message (AN1-GT1 review2, Minor 7).
    lab.clearMessage?.();
    if (discarded) lab.setStatus(STATUS.cancelled);
    render();
    lab.sync();
    lab.emit('gdtarmed', {type, seeded: false});
    return true;
  }
  // The split's main half: arms the current type; pressed while armed (the toast, or a new item's bar) it disarms.
  function toggle() {
    // Review2 Minor 7: a frame kept aside that this drops says Discarded. (disarm said it), not "GD&T off.".
    if (placing || draft?.mode === 'new') { const discarded = Boolean(aside); disarm(); if (!discarded) lab.setStatus(STATUS.off); return; }
    if (lab.draftOpen() && lab.guardDraftLoss(() => arm())) return;
    arm();
  }
  function disarm() {
    const was = Boolean(placing || draft || aside || anchorMove);
    placing = null;
    if (draft) cancel({silent: true});
    dropAside();
    endAnchorMove();
    render();
    lab.sync();
    return was;
  }
  function placeFromHover(target) {
    if (!placing) return false;
    const pick = pickFromHover(target);
    if (!pick) return false;
    const spot = lab.spotFor(pick);
    if (!spot) return false;
    placing = null;
    startDraft(spot);
    lab.sync();
    return true;
  }
  function startDraft(spot) {
    const content = newContent(type, {usedLetters: datumLettersOf(items), standard: lab.standard(), units: lab.units()});
    const record = buildAnnotation({id: 'draft', type, spot, content, standard: lab.standard(), raisedBy: lab.raiser(), now: new Date()});
    if (!record) { lab.setStatus('That spot cannot hold an annotation.'); return false; }
    draft = {record, mode: 'new', editId: null, editRow: 0, editSide: 'arrow', start: snapshotOf(record), caret: type === 'text' ? 'box' : null, asking: false};
    askedBefore = true;
    selectedId = 'draft';
    menu = null;
    render();
    lab.emit('gdtdraftopen', {type, anchor: clone(record.anchor)});
    // The Tolerance field takes the typing at once. Card 2.53 (call 24): a new text's caret goes on the box on the model, as
    // Edit's does.
    if (type === 'text') queueMicrotask?.(() => focusCaret());
    else queueMicrotask?.(() => lab.doc.querySelector('#gdt-bars [data-focus="val-0"], #gdt-bars [data-focus="fin-value-0"], #gdt-bars [data-focus="w-arrow-size"]')?.focus({preventScroll: true}));
    return true;
  }

  // ---- editing ----
  function edit(id) {
    const item = byId(id);
    if (!item || lab.phone() || !PLACEABLE_TYPES.includes(item.type)) return false;
    if (draft?.editId === id) return true;
    if (draft) cancel({silent: true});
    askedBefore = false;
    placing = null;
    dropAside();
    endAnchorMove();
    lab.leaveAnnotate();
    // Review Minor 3: editing ends Measure, Place Pin, a spot move and a Section face pick, as arming does.
    lab.endOtherTools();
    draft = {record: clone(item), mode: 'edit', editId: id, editRow: 0, editSide: 'arrow', start: snapshotOf(item), caret: item.type === 'text' ? 'box' : null, asking: false};
    selectedId = id;
    litId = null;
    menu = null;
    render();
    lab.sync();
    lab.emit('gdtedit', {id});
    // Card 2.53 (R2 13A): Edit on a text puts the caret on its box on the model.
    if (item.type === 'text') queueMicrotask?.(() => focusCaret());
    return true;
  }

  // ---- card 2.53: typing on a text callout (batch-1 F9; R2 12, R3 5A, G13; calls 24, 25) ----
  // One text, two fields: the box's textarea on the model and the bar's field both write it through change({kind: 'text'}).
  // `draft.caret` says which one has the caret; the other shows its words muted. A field taking focus takes the caret.
  function caretTo(where) {
    if (!draft || draft.record.type !== 'text' || (where !== 'box' && where !== 'bar') || draft.caret === where) return;
    draft.caret = where;
    render();
    lab.emit('gdtcaret', {where});
  }
  // The caret into its field, at the end of the words (Edit, a new text, Cancel on the empty-text question).
  function focusCaret() {
    if (!draft || draft.record.type !== 'text') return;
    const field = lab.doc?.querySelector?.(draft.caret === 'bar' ? TEXT_BAR_FIELD : TEXT_BOX_FIELD);
    if (!field) return;
    field.focus?.({preventScroll: true});
    const end = String(field.value ?? '').length;
    try { field.setSelectionRange?.(end, end); } catch { /* a field that takes no selection */ }
  }
  // Card 2.53 review fix 1: the caret back into its field after a press that did not end the typing (an orbit, a pan, a
  // bar button or menu row), with its selection as the field kept it. Nothing while it asks or a bar menu is open.
  function refocus() {
    if (!draft || draft.record.type !== 'text' || draft.asking || menu) return false;
    const field = lab.doc?.querySelector?.(draft.caret === 'bar' ? TEXT_BAR_FIELD : TEXT_BOX_FIELD);
    if (!field || lab.doc?.activeElement === field) return false;
    field.focus?.({preventScroll: true});
    return true;
  }
  // The one handler both fields share for a paste (R4 17B, R6 12A): typing stops at TEXT_MAX (both fields carry maxlength
  // and the model cuts there too); a paste that would go past it is refused whole, with the yellow line.
  function guardTextPaste(event) {
    if (!draft || draft.record.type !== 'text' || !event || event.defaultPrevented) return false;
    const field = event.target;
    const value = String(field?.value ?? draft.record.text.text);
    const start = Number.isInteger(field?.selectionStart) ? field.selectionStart : value.length;
    const end = Number.isInteger(field?.selectionEnd) ? field.selectionEnd : start;
    let pasted = '';
    try { pasted = String(event.clipboardData?.getData?.('text/plain') ?? ''); } catch { pasted = ''; }
    // A field turns a pasted CR LF or CR into one line break.
    pasted = pasted.replace(/\r\n?/g, '\n');
    if (value.length - Math.abs(end - start) + pasted.length <= TEXT_MAX) return false;
    event.preventDefault();
    lab.setStatus(STATUS.pasteRefused, {kind: 'warning'});
    lab.emit('gdttextrefused', {length: pasted.length});
    return true;
  }

  // ---- Done and Cancel ----
  function done() {
    if (!draft || draft.asking || validation().block) return false;
    if (draft.record.type === 'text' && !draft.record.text?.text?.trim()) return emptyText();
    const now = new Date();
    let saved = null;
    if (draft.mode === 'new') {
      saved = store.add({...draft.record, id: newId(), createdAt: now.toISOString(), updatedAt: now.toISOString()});
    } else {
      const stored = byId(draft.editId);
      const edited = editedFromDraft(stored, now);
      // Review Minor 6: an edit that changed nothing closes without a save or an Undo step.
      if (edited && snapshotOf({...edited, updatedAt: stored.updatedAt}) === snapshotOf(stored)) {
        draft = null; selectedId = null; menu = null; aside = null;
        render(); lab.sync();
        return stored.id;
      }
      saved = edited ? store.update(edited) : null;
    }
    if (!saved) return false;
    refresh();
    lab.recordStep();
    const wasDatum = saved.type === 'datum' && draft.mode === 'new';
    draft = null;
    selectedId = null;
    menu = null;
    say((lab.partShown?.(saved) ?? true) ? STATUS.saved(itemName(saved)) : STATUS.savedHidden(itemName(saved)));
    lab.emit('gdtsaved', {id: saved.id, type: saved.type});
    // "New datum on the model": the frame kept aside comes back with the new letter in the cell it came from.
    if (aside && wasDatum) resume(saved.datum.letter);
    render();
    lab.sync();
    lab.listChanged();
    return saved.id;
  }
  // Card 2.53 (R4 18A, R6 3B, R6 12A; call 28): Done (or Enter, or a click outside) on a text with no words. A new one goes
  // quietly, with no line. A saved one asks first through the module's confirm (main.js askEmptied: "Delete {name}?" and
  // Cancel and Delete, with 2.47's line when it has open issues); Delete removes it as the menu's Delete does (one Undo
  // step), Cancel goes back to editing with the caret where it was. While it asks, Done does nothing again. An answer for
  // an edit that ended meanwhile (a host removed the callout, the question closed quietly) does nothing.
  function emptyText() {
    if (draft.mode === 'new') {
      draft = null;
      selectedId = null;
      menu = null;
      lab.emit('gdtcancel', {empty: true});
      render();
      lab.sync();
      return false;
    }
    const id = draft.editId;
    const item = byId(id);
    if (!item) return false;
    let asked = null;
    try { asked = lab.askEmptied?.(item) || null; } catch (error) { (globalThis.reportError || console.error)(error); }
    // No question to ask: the edit stays open, nothing is lost.
    if (!asked) return false;
    const asking = draft;
    asking.asking = true;
    Promise.resolve(asked).then(yes => {
      if (draft !== asking) return;
      asking.asking = false;
      if (yes === true && byId(id)) { removeNow(id); return; }
      focusCaret();
    }, error => {
      if (draft === asking) asking.asking = false;
      (globalThis.reportError || console.error)(error);
    });
    return false;
  }
  function cancel({silent = false} = {}) {
    if (!draft) return false;
    const wasDatumAside = aside && draft.record.type === 'datum' && draft.mode === 'new';
    // Review Minor 4: a draft dropped by another action (arming a tool, editing another item) with anything typed says so.
    // Card 01a (KYU-275): an edit says "Discarded." only when it changed something (done()'s compare), its own Cancel too.
    const isEdit = draft.mode === 'edit';
    const changed = isEdit ? editChanged() : snapshotOf(draft.record) !== draft.start;
    endQuestion();
    draft = null;
    selectedId = null;
    menu = null;
    if (changed || (!silent && !isEdit)) lab.setStatus(STATUS.cancelled);
    lab.emit('gdtcancel', {});
    // Review M3: only the user's own Cancel of the datum brings the frame kept aside back; any other end drops it.
    if (wasDatumAside && !silent) resume(null);
    else dropAside();
    render();
    lab.sync();
    return true;
  }
  // "New datum on the model" (the mechanism: the frame's draft is kept aside, Datum placing arms, and the frame's edit
  // resumes after that datum is saved or cancelled; a saved datum fills the cell the menu was opened from).
  function newDatum(row, cell) {
    if (!draft) return;
    aside = {draft: clone(draft), row, cell};
    draft = null;
    menu = null;
    type = 'datum';
    placing = 'datum';
    selectedId = null;
    lab.clearMessage?.();
    render();
    lab.sync();
    lab.emit('gdtnewdatum', {row, cell});
  }
  function resume(letter) {
    const kept = aside;
    aside = null;
    if (!kept) return;
    draft = kept.draft;
    type = draft.record.type;
    if (letter && draft.record.gdt) {
      const gdt = clone(draft.record.gdt);
      gdt.rows[kept.row].datums[kept.cell] = letter;
      setRecord({...draft.record, gdt: normalizeGdt(gdt)});
    }
    draft.editRow = kept.row;
    draft.start = kept.draft.start;
    selectedId = draft.mode === 'edit' ? draft.editId : 'draft';
  }

  // ---- dragging (the overlay reports) ----
  function onDrag(id, phase) {
    dragging = phase === 'start' ? {id, phase} : null;
    lab.stage?.classList.toggle('xa-dragging', phase === 'start');
  }
  function onBoxDrop(id, offset) {
    if (id === 'draft' || draft?.editId === id) { if (draft) draft.record = withBoxOffset(draft.record, offset) || draft.record; }
    if (id === 'draft') { render(); followDirty(); return; }
    const item = byId(id);
    if (!item) return;
    store.update(withBoxOffset(item, offset));
    refresh();
    lab.recordStep();
    lab.emit('gdtmoved', {id, offset});
    render();
  }
  function onAnchorDrop(id, spot) {
    if (id === 'draft' || draft?.editId === id) { if (draft) draft.record = reanchoredAnnotation(draft.record, spot) || draft.record; }
    if (id === 'draft') { render(); followDirty(); return; }
    const item = byId(id);
    if (!item) return;
    const moved = reanchoredAnnotation(item, spot);
    if (!moved) return;
    store.update(moved);
    refresh();
    // Card 2.51 (batch-1 R4 9B, R3 7A; calls 19, 20): the linked pins that sit on the old anchor move with it, and both
    // writes are one Undo step (recorded after both). A throw there moves no pin; the callout still moves.
    let pins = [];
    try { pins = lab.followAnchor?.(item, spot) || []; } catch (error) { (globalThis.reportError || console.error)(error); pins = []; }
    lab.recordStep(pins.length ? {pins} : undefined);
    lab.emit('gdtreanchored', {id, anchor: clone(moved.anchor), pins: pins.map(pin => pin.id)});
    render();
    lab.listChanged();
  }

  // ---- Move anchor (card 2.51; batch-1 F4c, R2 9B, G8 B) ----
  // From the item menu's "Move anchor": a saved item's anchor is picked again, as a pin's Move spot. Starting ends a bar,
  // placing, Annotate and the other tools, as Edit does; a pin draft is asked about first. No line of its own besides the
  // tool line (main.js); the item is not selected.
  function startAnchorMove(id) {
    const item = byId(id);
    if (!item || lab.phone() || !lab.loaded() || !PLACEABLE_TYPES.includes(item.type)) return false;
    if (anchorMove?.id === id) return true;
    if (lab.draftOpen?.() && lab.guardDraftLoss?.(() => startAnchorMove(id))) return false;
    if (draft) cancel({silent: true});
    placing = null;
    dropAside();
    lab.leaveAnnotate();
    lab.endOtherTools();
    lab.closeDropdown();
    anchorMove = {id};
    lab.clearMessage?.();
    render();
    lab.sync();
    lab.emit('gdtanchormove', {id});
    return true;
  }
  function endAnchorMove() {
    if (!anchorMove) return false;
    anchorMove = null;
    lab.stage?.classList.toggle('xa-anchoring', false);
    return true;
  }
  // Escape or Stop moving: the anchor stays (no line, no step).
  function cancelAnchorMove() {
    const id = anchorMove?.id;
    if (!endAnchorMove()) return false;
    render();
    lab.sync();
    lab.emit('gdtanchorcancel', {id});
    return true;
  }
  // The click (main.js, the hover the press showed): a face, edge, vertex or centre is the new anchor (the pin's rule,
  // pickFromHover, as the handle's drag resolved it); a whole part or nothing is refused and the move stays armed.
  function anchorFromHover(target) {
    if (!anchorMove) return false;
    const pick = pickFromHover(target);
    const spot = pick ? lab.spotFor(pick) : null;
    return anchorAt(spot);
  }
  function anchorAt(spot) {
    if (!anchorMove || !spot) return false;
    const id = anchorMove.id;
    endAnchorMove();
    if (!byId(id)) { render(); lab.sync(); return false; }
    onAnchorDrop(id, spot);
    lab.sync();
    return true;
  }
  // Card 2.53 (R1 13, R2 13A; call 23): one click on a text callout selects it (the lit ring, no bar); frames, datums,
  // finishes and welds keep click-to-edit. A click on the text being edited (its box's edge) moves the caret to the box.
  function click(id) {
    if (placing) return;
    if (draft?.record.type === 'text' && (id === 'draft' || id === draft.editId)) { caretTo('box'); focusCaret(); return; }
    if (byId(id)?.type === 'text') { select(id); return; }
    edit(id);
  }
  function select(id) {
    if (!byId(id)) return false;
    // Another item's open bar goes, as opening another item's edit drops it.
    if (draft) cancel({silent: true});
    dropAside();
    selectedId = id;
    litId = null;
    render();
    lab.sync();
    lab.emit('gdtselect', {id});
    return true;
  }

  // ---- the item menu's actions ----
  // Card 2.53 (call 23): a double click on a box resets it too (annotation-view.js bindMarkDrag `reset`); a new item's
  // draft goes back to its home spot quietly, as its drag was quiet.
  function resetPosition(id) {
    if (id === 'draft' && draft?.mode === 'new') { draft.record = withBoxOffset(draft.record, null) || draft.record; render(); return; }
    const item = byId(id);
    if (!item) return;
    if (draft?.editId === id) draft.record = withBoxOffset(draft.record, null) || draft.record;
    if (!item.boxOffset3d) { render(); return; }
    store.update(withBoxOffset(item, null));
    refresh();
    lab.recordStep();
    say(STATUS.reset(itemName(item)));
    render();
  }
  // Card 2.52 (batch-1 R3 1B, R4 14A; call 32): the datum's right-click menu's Leader end rows: the choice is saved in the
  // datum's `leader.end`, one Undo step, with no line (no words are ruled for it). The same choice again, or an item that is
  // not a datum, changes nothing. A bar open on another item stays open.
  function setLeaderEnd(id, end) {
    const item = byId(id);
    if (!item || item.type !== 'datum' || !DATUM_ENDS.includes(end) || datumEndOf(item) === end) return false;
    const saved = store.update(normalizeAnnotation({...item, leader: {...item.leader, end}, updatedAt: new Date().toISOString()}));
    if (!saved) return false;
    refresh();
    lab.recordStep();
    lab.emit('gdtleaderend', {id, end});
    render();
    lab.listChanged();
    return true;
  }
  // Card 2.47 (batch-1 R2 5A, R3 8A, G9 B): a callout with open issues raised from it asks first (the menu's Delete, Del or
  // Backspace): `lab.askDelete(item)` (main.js) shows the confirm and gives a promise of the answer, or nothing when the
  // callout has no open issue (it goes at once, as before). Delete removes it as before (one Undo step; the issues and their
  // pins stay, still carrying its id, so ⌘Z brings the mark back, R4 7A); Cancel keeps it. An answer for a callout already
  // gone (a host removed it meanwhile) does nothing.
  function remove(id) {
    const item = byId(id);
    if (!item) return false;
    let asked = null;
    try { asked = lab.askDelete?.(item) || null; } catch (error) { (globalThis.reportError || console.error)(error); }
    if (!asked) return removeNow(id);
    Promise.resolve(asked).then(yes => { if (yes === true && byId(id)) removeNow(id); }, error => { (globalThis.reportError || console.error)(error); });
    return true;
  }
  function removeNow(id) {
    const item = byId(id);
    if (!item) return false;
    const message = item.type === 'datum' ? datumInUseMessage(item.datum.letter, datumUseCount(items, item.datum.letter)) : null;
    if (draft?.editId === id) { endQuestion(); draft = null; menu = null; }
    if (anchorMove?.id === id) endAnchorMove(); // Card 2.51
    store.remove(id);
    refresh();
    lab.recordStep();
    if (selectedId === id) selectedId = null;
    if (litId === id) litId = null;
    say(message || STATUS.deleted(itemName(item)));
    // GT1b review Minor 4: only the removal of the frame kept aside ends it.
    if (aside?.draft.editId === id) dropAside();
    lab.emit('gdtdeleted', {id, message});
    render();
    lab.sync();
    lab.listChanged();
    return true;
  }
  function copy(id) {
    const item = byId(id);
    if (!item) return '';
    const text = copyText(item, {units: lab.units()});
    // Review Minor 7: "Copied" only once the clipboard took it.
    Promise.resolve(lab.copy(text)).then(ok => { lab.setStatus(ok === false ? STATUS.copyFailed : STATUS.copied); lab.emit('gdtcopied', {id, text, ok: ok !== false}); });
    return text;
  }
  function raiseIssue(id) {
    const item = byId(id);
    if (!item) return false;
    if (draft) cancel({silent: true});
    const title = issueTitle(item, {units: lab.units()});
    // Card 2.46 (batch-1 R6 13A): the callout's id goes with the draft onto the issue's pin; nothing is written here.
    lab.raiseIssue(pickFromRecord(item), title, item.id);
    lab.emit('gdtraise', {id, title});
    return true;
  }

  // ---- the list ----
  // Card 2.59 (B9-13): `turn: false` lights without the list's turn: a pin standing behind its callout's mark opens with
  // its own turn to the same point (openPin), which a second turn would cut short.
  function light(id, {turn = true} = {}) {
    const item = byId(id);
    if (!item) return;
    // Wave 7 fix review m4 (DECISIONS "Wave 7 fix review calls"): lighting an item whose part is hidden (its list row) shows
    // the part first, one Undo step, as an Issues list click does for a pin.
    const shownAgain = lab.partShown && !lab.partShown(item) ? Boolean(lab.showPart?.(item)) : false;
    litId = id;
    if (turn) lab.turnTo(item);
    render();
    lab.listChanged();
    if (shownAgain) say(STATUS.shownAgain(cleanName(item.anchor?.occurrenceLabel)));
    lab.emit('gdtlit', {id, shown: shownAgain});
  }
  // Card 01a (KYU-275, Q9B): the list's Edit opens the item's bar and turns the model to it, its hidden part shown first
  // (one Undo step), as a row click lights it. Text callouts open too (a click on the model only selects them).
  function editFromList(id) {
    const item = byId(id);
    if (!item || !canEdit() || lab.phone() || !PLACEABLE_TYPES.includes(item.type)) return false;
    const shownAgain = lab.partShown && !lab.partShown(item) ? Boolean(lab.showPart?.(item)) : false;
    if (!edit(id)) return false;
    lab.turnTo(item);
    if (shownAgain) say(STATUS.shownAgain(cleanName(item.anchor?.occurrenceLabel)));
    return true;
  }
  function clearLit() {
    if (!litId && !(selectedId && !draft)) return false;
    litId = null;
    if (!draft) selectedId = null;
    render();
    lab.listChanged();
    return true;
  }

  // Card 2.59 fix round 4: the ring lit for an open issue goes when it closes, and only the ring: the item the person
  // selected stays selected (clearLit also drops the selection).
  function unlight(id) {
    if (!id || litId !== id) return false;
    litId = null;
    render();
    lab.listChanged();
    return true;
  }

  // ---- keys ----
  // Card 01a (KYU-275): the bar's main field of each callout (gdt-bars.js data-focus) and the text's box on the model.
  const MAIN_FIELD = /^(?:val-\d+|fin-value-\d+|text|w-.+)$/;
  const mainField = field => Boolean(field.closest?.('#gdt-bars') && MAIN_FIELD.test(field.dataset?.focus || '') && !field.closest('.xa-pop'))
    || Boolean(field.classList?.contains('annotation-text-input'));
  function onKey(event) {
    if (event.defaultPrevented || lab.phone()) return false;
    if (event.key !== 'Delete' && event.key !== 'Backspace') return false;
    if (event.metaKey || event.ctrlKey || event.altKey) return false;
    const target = event.target;
    // Card 01a (KYU-275, Q11B): in the bar's main field (a tolerance, a roughness value, the text, a weld field, or the
    // text's box on the model) left empty, the key removes the saved callout being edited. Menu fields and new drafts type.
    // Card 01b (KYU-275): a held key's repeat never does.
    // Card 01c (KYU-275): only Delete removes from the empty field; Backspace in a field only edits its text, always.
    const field = target?.closest?.('input, textarea, select, [contenteditable]');
    if (field && (event.key !== 'Delete' || event.repeat || !(draft?.mode === 'edit' && mainField(field) && String(field.value ?? '') === ''))) return false;
    const id = draft?.mode === 'edit' ? draft.editId : selectedId && selectedId !== 'draft' ? selectedId : litId;
    if (!id || !byId(id)) return false;
    event.preventDefault();
    if (!canEdit()) return true; // Card 01a: without the right the key does nothing
    return remove(id);
  }

  return {
    attachBars(created) { bars = created; render(); },
    // Card L41 (port 2.20, D2 commands.annotations): the host changed this model's items in the store; take them as another
    // tab's change is taken.
    storeChanged: () => external(),
    get store() { return store; },
    get items() { return clone(items); },
    get itemsView() { return items; },
    get type() { return type; },
    get typeLabel() { return TYPE_LABELS[type]; },
    get placing() { return Boolean(placing); },
    get placingType() { return placing; },
    get toast() { return placing ? TOASTS[placing] : ''; },
    // Review M3: a frame kept aside counts as an open bar (Undo and Redo stay off until it is back and closed).
    get barOpen() { return Boolean(draft || aside); },
    // Card 01a (KYU-275): an edit of a saved item differs from it (done()'s compare); false for no draft or a new one.
    get editChanged() { return editChanged(); },
    // Card 01a: leaving asks (a new draft, a frame kept aside, or a changed edit): the host's dirty flag and Escape read it.
    get leaveAsks() { return leaveAsks(); },
    get canEdit() { return canEdit(); },
    get editOpen() { return Boolean(draft); },
    // Card 01a (KYU-275): the saved item the bar edits (its bin), or null.
    get editingId() { return draft?.mode === 'edit' ? draft.editId : null; },
    // Card 2.53: a text callout's words are being typed (its box holds the textarea); the empty-text question is open.
    get textEditOpen() { return draft?.record.type === 'text'; },
    get asking() { return Boolean(draft?.asking); },
    get draft() { return draft ? clone(draft.record) : null; },
    get menuOpen() { return Boolean(menu); },
    get selectedId() { return selectedId; },
    get litId() { return litId; },
    get hasLit() { return Boolean(litId || (selectedId && !draft)); },
    get dragging() { return Boolean(dragging); },
    get validation() { return validation(); },
    // What the overlay draws: every stored item but the one being edited, then the draft.
    overlayItems() {
      const list = items.filter(item => item.id !== draft?.editId).map(item => ({record: item}));
      if (draft) list.push({record: draft.record, draft: true, editRow: draft.record.type === 'gdt' && draft.record.gdt.rows.length > 1 ? draft.editRow : null,
        editSide: draft.record.type === 'weld' && draft.record.weld.other ? draft.editSide : null, caret: draft.caret || null});
      return list;
    },
    chooseType(next) {
      if (!Object.hasOwn(TYPE_LABELS, next) || next === type) return;
      type = next;
      lab.emit('gdttype', {type});
      lab.sync();
    },
    toggle,
    arm,
    disarm,
    placeFromHover,
    edit,
    done,
    cancel,
    change,
    focusRow,
    focusSide,
    setMenu,
    closeMenu,
    newDatum,
    onDrag,
    onBoxDrop,
    onAnchorDrop,
    startAnchorMove,
    cancelAnchorMove,
    anchorFromHover,
    anchorAt,
    // Card 2.51: the item Move anchor runs on, or null (armedTools() reports it as `move`).
    get anchorMove() { return anchorMove ? anchorMove.id : null; },
    click,
    select,
    caretTo,
    refocus,
    guardTextPaste,
    resetPosition,
    setLeaderEnd,
    remove,
    copy,
    raiseIssue,
    light,
    editFromList,
    clearLit,
    unlight,
    onKey,
    render,
    // The snapshot's `annotations` (read live from the store) and the Undo restore.
    inspectionItems: () => clone(items),
    restore(list) {
      if (!store.key) return;
      store.restore(Array.isArray(list) ? list : []);
      refresh();
      if (draft?.mode === 'edit' && !byId(draft.editId)) { endQuestion(); draft = null; menu = null; }
      // GT1b review Major 1: a restore (a re-render's keep, a cancelled gesture) keeps the frame kept aside unless its own
      // item is gone; Undo and Redo are off while it is aside, so no restore can take its item back from under it.
      if (asideItemGone()) dropAside();
      if (selectedId && selectedId !== 'draft' && !byId(selectedId)) selectedId = null;
      if (litId && !byId(litId)) litId = null;
      if (anchorMove && !byId(anchorMove.id)) endAnchorMove();
      render();
      lab.listChanged();
    },
    // Escape: the edit rung closes the bar as Cancel does; the place rung disarms.
    escapeEdit() { if (!draft) return false; cancel(); return true; },
    // Review M3: Escape while placing the datum of "New datum on the model" brings the frame back.
    // Card 2.51: Move anchor takes this rung too (Escape keeps the old anchor).
    escapePlace() {
      if (anchorMove) return cancelAnchorMove();
      if (!placing) return false;
      placing = null;
      if (aside) { resume(null); render(); lab.sync(); return true; }
      render(); lab.sync(); lab.setStatus(STATUS.off);
      return true;
    },
    // Review M4: a re-render of the same model (a Settings change that rebuilds the scene) keeps an open bar and a frame
    // kept aside; only another model starts clean.
    openModel(modelKey, {keep = false} = {}) {
      if (keep && modelKey && store.key === modelKey) { refresh(); render(); lab.listChanged(); return; }
      endQuestion();
      placing = null; draft = null; aside = null; menu = null; selectedId = null; litId = null; endAnchorMove();
      store.open(modelKey || null);
      refresh();
      render();
      lab.listChanged();
    },
    // A phone width ends placing and any bar (phones view only).
    // A phone width ends placing and any bar (phones view only); Measure, Place Pin or Annotate armed by any path (a menu,
    // a chip, Move spot) cancels a GT1 bar or placing, as arming them from the row does.
    // Card 2.51: and Move anchor (`otherToolArmed` leaves Move anchor's own `move` out).
    sync() {
      if ((placing || draft || aside) && (lab.phone() || lab.otherToolArmed?.())) disarm();
      if (anchorMove && (lab.phone() || lab.otherToolArmed?.())) cancelAnchorMove();
    },
    get state() {
      return {type, placing, toast: placing ? TOASTS[placing] : '', draft: draft ? {mode: draft.mode, editId: draft.editId, editRow: draft.editRow, editSide: draft.editSide, caret: draft.caret || null,
        asking: Boolean(draft.asking), record: clone(draft.record)} : null,
        aside: aside ? {row: aside.row, cell: aside.cell} : null, menu, selectedId, litId, items: clone(items), validation: validation(), storageKey: store.key,
        degraded: store.degraded, anchorMove: anchorMove ? anchorMove.id : null};
    },
  };
}
