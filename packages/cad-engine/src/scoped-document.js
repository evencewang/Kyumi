// Card L2 (port 2.2, 27.6A, design D2 "Scope"): the page lookups of one viewer, scoped to its root. createViewer shadows
// `document` with this object, so every `document.querySelector('#id')` line in main.js (and the modules handed it as
// `doc`) reads the same and finds that viewer's own element, never another viewer's on the same page.
//
// Lookups (querySelector, querySelectorAll, getElementById) search the root. Everything else is the page's document:
// creating nodes, focus (activeElement), elementFromPoint, the browser's full screen (card 03a), fonts, the clipboard fallback, listeners, body and
// documentElement (L5 moves the body and documentElement side effects to the root). Card L3: with the viewer's
// `lifecycle` (lifecycle.js), document listeners carry its signal, `defaultView` is its window, and the page objects it
// listens on (the fonts, the lab page's header buttons) hand their listeners the signal too.
//
// `pageSelectors`: what the host page owns outside the root that the lab's code still reads: the lab page's header (the
// model name, the mode line, Open, Sample and the file input). They resolve on the page until the host seams replace
// them (L4's services, L8 labChrome, L17 host.setMode); any other selector finds nothing outside the root. Card 2.24
// (L45): the full screen shell (`body`) left this list; card 03a (KYU-230): full screen is the browser's, of the page's root.
export const LAB_PAGE_SELECTORS = Object.freeze(['#model-name', '#mode-status', '#open', '#file', '#demo']);

export function createScopedDocument(root, {pageSelectors = LAB_PAGE_SELECTORS, lifecycle = null} = {}) {
  const page = root.ownerDocument;
  const pageOwned = new Set(pageSelectors);
  const bind = name => (...args) => page[name](...args);
  const onPage = element => (element && lifecycle ? lifecycle.signalled(element) : element);
  return {
    root,
    nodeType: page.nodeType,
    querySelector: selector => root.querySelector(selector) ?? (pageOwned.has(selector) ? onPage(page.querySelector(selector)) : null),
    querySelectorAll: selector => root.querySelectorAll(selector),
    getElementById: id => root.querySelector(`#${CSS.escape(id)}`) ?? (pageOwned.has(`#${id}`) ? onPage(page.getElementById(id)) : null),
    get body() { return page.body; },
    get documentElement() { return page.documentElement; },
    get activeElement() { return page.activeElement; },
    get defaultView() { return lifecycle?.window ?? page.defaultView; },
    get fullscreenElement() { return page.fullscreenElement; },
    get fonts() { return lifecycle ? lifecycle.signalled(page.fonts) : page.fonts; },
    get visibilityState() { return page.visibilityState; },
    get hidden() { return page.hidden; },
    createElement: bind('createElement'),
    createElementNS: bind('createElementNS'),
    createTextNode: bind('createTextNode'),
    createDocumentFragment: bind('createDocumentFragment'),
    elementFromPoint: bind('elementFromPoint'),
    elementsFromPoint: bind('elementsFromPoint'),
    execCommand: bind('execCommand'),
    exitFullscreen: bind('exitFullscreen'),
    addEventListener: (type, listener, options) => (lifecycle ? lifecycle.listen(page, type, listener, options) : page.addEventListener(type, listener, options)),
    removeEventListener: bind('removeEventListener'),
    dispatchEvent: bind('dispatchEvent'),
  };
}
