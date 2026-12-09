// Card 2.8a (L8, L17, L18; 34.2B, 39 F1A, CC14, 14.4; design D2 "options" and "host"): what of the lab page's own frame the
// viewer draws or reaches, by the host's options. The lab page passes the lab defaults (lab-services.js LAB_OPTIONS), so
// it keeps its header, its Open and Sample buttons, its mode line and its Theme row exactly as tested (Q1A); the app
// passes false and draws its own header, breadcrumb, status word and theme.
import {LAB_PAGE_SELECTORS} from './scoped-document.js';

// L8 (34.2B): the lab page's header: the file name box (#model-name, the breadcrumb's model), its mode line
// (#mode-status, which only the lab's own setMode writes), Open, its file input and Sample. With `labChrome` false the
// viewer never reaches for them (the app's breadcrumb names the file, a STEP file arrives by upload, and a host that
// leaves out setMode gets the lab's, which then finds no line), so a page element with one of these ids is left alone.
export const LAB_CHROME_SELECTORS = Object.freeze(['#model-name', '#mode-status', '#open', '#file', '#demo']);
export function pageSelectorsFor(options = {}) {
  if (options?.labChrome !== false) return LAB_PAGE_SELECTORS;
  return LAB_PAGE_SELECTORS.filter(selector => !LAB_CHROME_SELECTORS.includes(selector));
}

// L17 (39 F1A, CC14): the mode word goes to the host (`host.setMode`), the lab's mode name only ("View", "Measure",
// "Place Pin", "Section", ...); the host adds what it wants around it (the lab page ", local preview", the app "Rev N · ").
// The host hears a word once, when it changes. A host whose setMode throws is reported and the viewer goes on (round 46
// checklist 1): the word is the host's to show, and nothing of the lab's depends on it.
const report = error => (globalThis.reportError || console.error)(error);
export function createModeReporter(host) {
  let last = null;
  return word => {
    if (word === last) return false;
    last = word;
    try { host?.setMode?.(word); } catch (error) { report(error); }
    return true;
  };
}

// L18 (14.4): with `ownThemeRow` false the host owns the theme (the app's Dark follows its own setting), so Settings has
// no Theme row. The row goes with its group heading ("Look" holds only Theme), so no empty heading is left. Answers
// whether it removed the row.
export function dropThemeRow(panel) {
  const line = panel?.querySelector?.('[data-setting="theme"]')?.closest?.('.settings-line');
  if (!line) return false;
  const heading = line.previousElementSibling;
  const next = line.nextElementSibling;
  const alone = heading?.classList?.contains('settings-group') && (!next || next.classList?.contains('settings-group') || !next.classList?.contains('settings-line'));
  line.remove();
  if (alone) heading.remove();
  return true;
}
