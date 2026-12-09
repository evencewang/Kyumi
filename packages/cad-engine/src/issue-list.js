// Card L12 (port 2.9; design D2 renderIssueList, D7 "The 3D issue list"; 13.3, Z1B, Z1b A, 39 R1A to R6A, 39 P4A): the
// host's issue list drawn with the lab's own tile and fold, so the tiles, the "Pinned on rev N" note and the fold row look
// as the lab's list does (pins boards 3 to 5). The host keeps its frame, bucket tabs, search and filters, and hands in
// what to show:
//   bucket         'open' | 'closed' | 'archived'
//   pinned         PinView[]  the issues pinned on this file version, in the host's order;
//   olderRevision  PinView[]  pinned on an older revision: row 3 reads "Pinned on rev N" (no head here, Z1b A);
//   unpinned       IssueTile[] the bucket's issues with no pin on this file, after search and filters: the fold;
//   foldOpen       the fold's state (closed every time the panel opens, 39 R2A; open by itself when a search matches only
//                  there, 38 8A: the host decides both);
//   onDrawing      IssueTile[] (card 2.41; 47.4 PK5, 49 8A, 3.11e `pin_scope=on_drawing`) the bucket's issues pinned on
//                  this revision's 2D drawing (58.9 A), after search and filters: the "On 2D" row below the fold. Optional;
//                  empty hides the row (no drawing, 8A; "Attached to" active, 58.8 A: the host leaves it empty as it does
//                  the fold);
//   onDrawingOpen  that row's state, as foldOpen (closed every time the panel opens, 39 R2A: the host decides);
//   emptyText      the line when no tile has a pin here (39 P5A), before the fold; '' draws none (PK13: the host's);
//   openId         the opened issue's id: its tile is selected.
// Handlers: open(issueId) for a tile, delete(issueId) for its trash, toggleFold(open) for the fold row, (card 2.41) the
// optional toggleOnDrawing(open) for the "On 2D" row, (card 2.16f) the optional targetOf(issueId), the viewer's target
// text for a tile's full spot, and (card 2.57) the optional markOf(issueId), the viewer's badge and re-find note for a
// pinned tile's row 3. placePin and openRevision belong to the opened issue's pin line, which the host draws. Returns a
// function that removes the list.
import {issueTile, LIST_EMPTY} from './comments-panel.js';
import {CUT_HIDDEN_MARKER, PART_HIDDEN_MARKER, USER_HIDDEN_MARKER} from './pin-model.js';

// Card 2.57: the badges the lab's own list draws (pin-model.js), the only ones a host's markOf may hand in.
const MARKERS = [CUT_HIDDEN_MARKER, PART_HIDDEN_MARKER, USER_HIDDEN_MARKER];

export const FOLD_WORDS = 'Not pinned';
// Card 2.41 (47.4 PK5, 49 8A; pins board 4, cell "On 2D"): the row's words and its tiles' note line, both ruled.
export const ON_DRAWING_WORDS = 'On 2D';
export const ON_DRAWING_NOTE = 'Pinned on the drawing';
// The lab tree's chevron (tree.js GLYPHS.chev), 12 px, turned when the fold is open.
const CHEV = 'M6.2 3.4 5.1 4.5 8.6 8l-3.5 3.5 1.1 1.1L10.8 8z';

// A host's PinView (or IssueTile, no spot) as the tile reads a pin.
const tileOf = view => ({id: view.issueId, title: String(view.title ?? ''), kind: view.kind, severity: view.severity,
  anchor: view.anchor ?? null, drawings: view.drawings});
const nameOf = view => String(view.raiser?.name || '').trim();
// The revision an older-revision pin was placed on (D2 PinView: pinnedOnRevision, else its revision).
// Card 2.9b: a project file counts versions, not revisions (3.11d's pinned_on_version): the host passes
// `revisionWord: 'version'`. "Pinned on version N" is Evence's word (PK3 A; W18, approved as drawn, 59.8).
export const REVISION_WORDS = Object.freeze({rev: 'rev', version: 'version'});
export const revisionNote = (view, word = 'rev') => `Pinned on ${REVISION_WORDS[word] || 'rev'} ${view.pinnedOnRevision ?? view.revision}`;

// The fold row (39 R1A, R3A): the chevron, "Not pinned" and the lab head's count chip, the count of tiles it holds.
// Card 2.41: the "On 2D" row is the same row with its own words and action (`label`, `action`).
export function foldRow(doc, {count, open = false, label = FOLD_WORDS, action = 'fold'}) {
  const row = doc.createElement('button');
  row.type = 'button';
  row.className = 'pin-fold';
  row.dataset.action = action;
  row.setAttribute('aria-expanded', String(open));
  row.innerHTML = `<span class="pin-fold-chev" aria-hidden="true"><svg viewBox="0 0 16 16" width="12" height="12" focusable="false"><path fill-rule="evenodd" d="${CHEV}"/></svg></span><span class="pin-fold-label">${label}</span><span class="side-card-count">${count}</span>`;
  row.setAttribute('aria-label', `${label}, ${count}`);
  return row;
}

export function renderIssueList(el, list = {}, handlers = {}) {
  const doc = el.ownerDocument || globalThis.document;
  const {pinned = [], olderRevision = [], unpinned = [], foldOpen = false, onDrawing = [], onDrawingOpen = false, openId = null} = list;
  const emptyText = list.emptyText ?? LIST_EMPTY;
  const open = id => handlers.open?.(id);
  const remove = id => { if (handlers.canDelete?.(id) !== false) handlers.delete?.(id); };
  // Card 2.16f (CC83 A): the viewer's target text (the re-found entity) for a tile with a spot, when the host hands it in.
  const targetOf = id => { try { return handlers.targetOf?.(id) || undefined; } catch (error) { (globalThis.reportError || console.error)(error); return undefined; } };
  // Card 2.57 (CC146): the viewer's row 3 for a pinned tile ("Hidden by cut", "Part hidden", "Pin hidden", the re-find
  // note), as the lab's own list draws it. Only the words the lab's list uses are drawn; a throwing host is reported.
  const markOf = id => {
    try {
      const mark = handlers.markOf?.(id);
      const marker = MARKERS.includes(mark?.marker) ? mark.marker : null;
      const note = typeof mark?.note === 'string' && mark.note.trim() ? mark.note : null;
      return marker || note ? {marker, note} : undefined;
    } catch (error) { (globalThis.reportError || console.error)(error); return undefined; }
  };
  // Card 2.41 (checklist 1): a throwing host handler is reported; the row stays as drawn.
  const toggleOnDrawing = next => { try { handlers.toggleOnDrawing?.(next); } catch (error) { (globalThis.reportError || console.error)(error); } };
  const tile = (view, options = {}) => {
    const target = options.spot === false ? undefined : targetOf(view.issueId);
    const state = target ? {...options.state, target} : options.state;
    return issueTile(tileOf(view), {open: view.issueId === openId, raiserName: nameOf(view), canDelete: handlers.canDelete?.(view.issueId) !== false, onOpen: open, onDelete: remove, ...options, ...(state ? {state} : {})});
  };

  // Keyboard focus stays on the same tile (or the fold row) when the host draws the list again, as the lab's list keeps it.
  const active = doc.activeElement;
  const focused = el.contains(active) ? {id: active.closest?.('.pin-row')?.dataset.pinId, action: active.dataset?.action || null} : null;

  // Card L6 (2.6): the lab's rules are scoped `.kcv .side-issues …`, so the list sits in a .kcv box of its own wherever
  // the host puts it (the viewer's side card slot or its own panel): div.kcv > div.side-issues.x-issue-list > .pin-list.
  // Dark follows the page's .dark, as the viewer's box does.
  const box = doc.createElement('div');
  box.className = 'kcv';
  const frame = doc.createElement('div');
  frame.className = 'side-issues x-issue-list';
  frame.dataset.bucket = list.bucket || 'open';
  const items = doc.createElement('div');
  items.className = 'pin-list';
  items.setAttribute('role', 'list');
  items.setAttribute('aria-label', 'Issues');
  // In each bucket (D7): the pinned tiles, then the older revision's with their note, then the fold row, then the "On 2D" row (2.41, 49 8A: below Not pinned).
  // Card 2.57: a pinned tile's row 3 is the viewer's (markOf); older-revision, fold and "On 2D" tiles have no pin here.
  const rows = [...pinned.map(view => { const state = markOf(view.issueId); return tile(view, state ? {state} : {}); }),
    ...olderRevision.map(view => tile(view, {state: {note: revisionNote(view, list.revisionWord)}}))];
  // The empty line when no tile has a pin, before the fold (39 P5A). PK13 is the host's: it passes '' for the fold alone
  // (A) or the line (B) when the bucket has unpinned issues.
  if (!rows.length && emptyText) {
    const empty = doc.createElement('p');
    empty.className = 'pin-list-empty';
    empty.textContent = emptyText;
    rows.push(empty);
  }
  if (unpinned.length) {
    // A fold with nothing to show hides its row (PK14 A): the host hands in the tiles left after search and filters.
    const fold = foldRow(doc, {count: unpinned.length, open: foldOpen});
    fold.addEventListener('click', () => handlers.toggleFold?.(!foldOpen));
    rows.push(fold);
    // The fold's tiles are the normal tile with no spot on row 2 and no badge (Z1 amended).
    if (foldOpen) rows.push(...unpinned.map(view => tile(view, {spot: false})));
  }
  // Card 2.41 (47.4 PK5, 49 8A, 58.8 A): the "On 2D" row below the fold, in the fold's look, hidden when its set is empty.
  // Its tiles have no spot on this file (so ] and [ skip them, as the fold's) and read "Pinned on the drawing" on the
  // note line; like every list tile they offer no Place Pin (the opened issue's pin line is the host's, PK21 A).
  if (Array.isArray(onDrawing) && onDrawing.length) {
    const row = foldRow(doc, {count: onDrawing.length, open: onDrawingOpen, label: ON_DRAWING_WORDS, action: 'on-drawing'});
    row.addEventListener('click', () => toggleOnDrawing(!onDrawingOpen));
    rows.push(row);
    if (onDrawingOpen) rows.push(...onDrawing.map(view => tile(view, {spot: false, state: {note: ON_DRAWING_NOTE}})));
  }
  items.replaceChildren(...rows);
  frame.append(items);
  box.append(frame);
  el.replaceChildren(box);

  if (focused) {
    const row = focused.id ? [...items.querySelectorAll('.pin-row')].find(item => item.dataset.pinId === focused.id) : null;
    const control = focused.action === 'fold' || focused.action === 'on-drawing' ? items.querySelector(`.pin-fold[data-action="${focused.action}"]`)
      : focused.action ? row?.querySelector(`[data-action="${focused.action}"]`) : row?.querySelector('.pin-row-open');
    control?.focus({preventScroll: true});
  }
  return () => { box.remove(); };
}
