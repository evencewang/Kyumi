// Card U3 (U3 visual check finding 1, 25 Sep): the row's dropdowns stop 16 px above the bottom chrome, the Measure card's
// top or, with no card, the pill's, wherever the dropdown's column meets them (design 3M-a: nothing passes over a
// dropdown). The stop above the nav cube stays in row.css; this adds a second cap through --x-bottom-clear-max.

export const BOTTOM_CLEAR_GAP = 16;
// Stack-top visual call 3: the resting view cluster (UX3's view pill, closed) is a second floor, 8 px under the dropdown,
// as the open pill's side gap (row.js VIEW_PILL_GAP). Settings grew past it with NV1a's Mouse and Input rows.
export const VIEW_CLUSTER_GAP = 8;

// Pure: the tallest a panel may be, in px, or null when nothing of the bottom chrome sits below it in its column.
// Rects are {left, right, top, bottom} in one frame; a cover's own `gap` overrides `gap`.
export function bottomClearMax(panel, covers = [], gap = BOTTOM_CLEAR_GAP) {
  const below = covers.filter(cover => cover && cover.right > cover.left && cover.right > panel.left && cover.left < panel.right && cover.top > panel.top);
  if (!below.length) return null;
  return Math.max(0, Math.floor(Math.min(...below.map(cover => cover.top - (Number.isFinite(cover.gap) ? cover.gap : gap))) - panel.top));
}

// Sets (or clears) the cap on every open panel in the dropdown slot. `covers()` gives the bottom chrome's elements;
// `clusters()` the view cluster's (8 px, VIEW_CLUSTER_GAP). The panel scrolls inside past the cap (row.css).
export function fitDropdownsAboveBottom(slot, covers, clusters = () => []) {
  const rects = (list, gap) => list.filter(element => element && !element.hidden).map(element => element.getBoundingClientRect())
    .filter(rect => rect.width > 0 && rect.height > 0).map(({left, right, top, bottom}) => ({left, right, top, bottom, gap}));
  const boxes = [...rects(covers(), BOTTOM_CLEAR_GAP), ...rects(clusters(), VIEW_CLUSTER_GAP)];
  for (const panel of slot.querySelectorAll(':scope > .tool-settings')) {
    const cap = panel.hidden ? null : bottomClearMax(panel.getBoundingClientRect(), boxes);
    const value = cap === null ? '' : `${cap}px`;
    if (panel.style.getPropertyValue('--x-bottom-clear-max') !== value) {
      if (value) panel.style.setProperty('--x-bottom-clear-max', value);
      else panel.style.removeProperty('--x-bottom-clear-max');
    }
  }
}

// Card S1 (U3 recheck, F4): the hidden-tags note ("1 dimension tag hidden; …") sits above the same bottom chrome, the
// Measure card or, with no card, the pill, wherever they meet its column. Pure: the note's `bottom` in px from the
// stage's bottom edge. `column` is {left, right}, `covers` rects {left, right, top, bottom}, all in one frame.
export const NOTE_FLOOR = 12;
export const NOTE_GAP = 8;
export function noteBottom(column, covers = [], stageBottom, {floor = NOTE_FLOOR, gap = NOTE_GAP} = {}) {
  const below = covers.filter(cover => cover && cover.right > cover.left && cover.bottom > cover.top && cover.right > column.left && cover.left < column.right);
  if (!below.length || !Number.isFinite(stageBottom)) return floor;
  return Math.max(floor, Math.ceil(stageBottom - Math.min(...below.map(cover => cover.top)) + gap));
}
