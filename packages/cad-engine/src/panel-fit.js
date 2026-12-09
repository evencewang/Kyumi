// A top-anchored stage panel stays clear of what sits below it (card F3 correction, panel item): its bottom stays
// `spare` px above the top of every visible element in `avoid` (the result strip and the Notes button). The panel then
// scrolls inside itself. Measured whenever the stage or one of those elements changes size, appears or disappears
// (a ResizeObserver reports all three). The panel itself is not observed: the fit writes to it, and it needs no layout
// of its own to be fitted (its top comes from its computed style, so a hidden panel is fitted too).

export const PANEL_FIT_SPARE = 8;
export const PANEL_FIT_VAR = '--panel-fit-max';

// The panel's largest height in px, or null when nothing below it is in the way (or the panel is not top-anchored).
// `top` is the panel's top and `avoid` the rectangles to stay above, both in the same coordinates.
export function panelFitMax({top, avoid = [], spare = PANEL_FIT_SPARE}) {
  if (!Number.isFinite(top)) return null;
  const limits = avoid.filter(rect => rect && rect.width > 0 && rect.height > 0 && rect.top > top).map(rect => rect.top - spare - top);
  return limits.length ? Math.max(0, Math.floor(Math.min(...limits))) : null;
}

// `panel`, `stage` and `avoid` are elements; the panel's top is read from its computed style (px from the stage's top,
// NaN for `auto` in the narrow layout, where the panel is anchored at the bottom and left alone).
export function createPanelFit({panel, stage, avoid = [], spare = PANEL_FIT_SPARE, computedStyle = element => getComputedStyle(element), Observer = globalThis.ResizeObserver}) {
  let last;
  function fit() {
    const top = parseFloat(computedStyle(panel).top);
    const stageTop = stage.getBoundingClientRect().top;
    const rects = avoid.filter(element => element && !element.hidden && !element.closest?.('[hidden]')).map(element => {
      const rect = element.getBoundingClientRect();
      return {top: rect.top - stageTop, width: rect.width, height: rect.height};
    });
    const max = panelFitMax({top, avoid: rects, spare});
    if (max === last) return max;
    last = max;
    if (max === null) panel.style.removeProperty(PANEL_FIT_VAR);
    else panel.style.setProperty(PANEL_FIT_VAR, `${max}px`);
    return max;
  }
  const observer = typeof Observer === 'function' ? new Observer(() => fit()) : null;
  if (observer) for (const element of [stage, ...avoid]) if (element) observer.observe(element);
  fit();
  return {fit, disconnect: () => observer?.disconnect(), get max() { return last; }};
}
