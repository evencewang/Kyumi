// The one wording for what waits while a model's index of faces and edges is still being made (attach-cad-index-after-view,
// design Decision 6; import-speed plan §15, contracts Part C, C7). The viewer shows a model as soon as its drawing is
// ready (a "view") and dims every tool that needs the index with one of these two sentences; the app says the same
// sentences on its own controls. This module has no import and no re-export, so a screen with no viewer can read the
// words from `@kyumi-ai/cad-engine/indexing-reasons` without loading the engine; the package entry exports both names too.

// Every label the viewer or the app puts in the sentences, each written as the subject of both. `pin` is the app's, for
// the pin of an opened issue: the viewer holds no pin while a view is on screen.
export const INDEXING_TOOLS = Object.freeze({
  measure: 'Measure',
  snapping: 'Snapping',
  placePin: 'Place Pin',
  pin: 'The pin',
  gdt: 'GD&T',
  annotate: 'Annotate',
  annotations: 'The annotations list',
  pins: 'The pin list',
  normalTo: 'Normal to',
  faceSection: 'A section from a face',
  cutSurfaces: 'Cut surface fill',
  properties: 'Properties',
});

// The reason a tool waits: while indexing runs, and once it has failed (`failed`). `tool` is a label of INDEXING_TOOLS.
export function indexingReason(tool, {failed = false} = {}) {
  return failed ? `${tool} needs the index, and indexing failed.` : `${tool} is available when indexing finishes.`;
}
