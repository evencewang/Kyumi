// Types of @kyumi-ai/cad-engine/indexing-reasons (src/indexing-reasons.js): the one wording for what waits while a
// model's index of faces and edges is still being made (attach-cad-index-after-view; import-speed plan §15, contracts
// Part C, C7). The module has no imports, so a screen with no viewer reads the words from this path without loading the
// engine; the package entry (index.d.ts) re-exports both names.

/** The reason a tool waits for the index: "{tool} is available when indexing finishes.", or, once indexing has failed
 * (`failed`), "{tool} needs the index, and indexing failed.". `tool` is a label of `INDEXING_TOOLS`. */
export function indexingReason(tool: string, options?: { failed?: boolean }): string;

/** Every label the viewer or the app puts in the two sentences (frozen), each written as the subject of both: "Measure",
 * "Snapping", "Place Pin", "The pin" (the app's, for the pin of an opened issue), "GD&T", "Annotate", "The annotations
 * list", "The pin list", "Normal to", "A section from a face", "Cut surface fill", "Properties". */
export const INDEXING_TOOLS: Readonly<{
  measure: string;
  snapping: string;
  placePin: string;
  pin: string;
  gdt: string;
  annotate: string;
  annotations: string;
  pins: string;
  normalTo: string;
  faceSection: string;
  cutSurfaces: string;
  properties: string;
}>;
