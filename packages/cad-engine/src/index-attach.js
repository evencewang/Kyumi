// Attaching the index to a view (attach-cad-index-after-view, design Decision 4; import-speed plan §15, contracts Part C,
// C5). A view is a model on screen whose display came without its index: the fields the measuring tools need, null on a
// view display (C2). When the build is ready the engine reads its final display again and takes only these fields from
// it, into the payload and the part objects the scene, the tools and the section effects already hold, so nothing is
// drawn again. Pure: no DOM, no Three.js; main.js attachIndex does the fetch and the set-up around it.

// The index fields: on every part, and on the payload.
export const INDEX_PART_FIELDS = Object.freeze(['geometryClass', 'capEligible', 'topologyDigest']);
export const INDEX_PAYLOAD_FIELDS = Object.freeze(['snapGeometry', 'skippedGeometry', 'validation']);

// The error an attach is refused with: the index does not belong to the model on screen. Marked as a failed conversion is
// (index.d.ts IndexMismatch): a host tells it by `indexMismatch`, and answers it with a full load.
export function indexMismatch(message) {
  return Object.assign(new Error(message), {name: 'IndexMismatch', indexMismatch: true});
}

// A payload with no generation is read as its bundle id's, as every reader does (deviation-sidecar.js).
const generationOf = payload => payload?.generation ?? payload?.bundleId;
const partIds = payload => (Array.isArray(payload?.shapes?.parts) ? payload.shapes.parts : []).map(part => part?.id);

// The identity check: `index` (the final display's payload) belongs to `view` (the payload on screen) when its bundle
// id and generation are the view's and its part ids are the view's, in order. Throws an IndexMismatch otherwise.
export function checkIndex(view, index) {
  if (typeof view?.bundleId !== 'string' || !view.bundleId || index?.bundleId !== view.bundleId) throw indexMismatch('The index is another bundle\'s than the model on screen.');
  if (generationOf(index) !== generationOf(view)) throw indexMismatch('The index is another generation\'s than the model on screen.');
  const shown = partIds(view), given = partIds(index);
  if (shown.length !== given.length || shown.some((id, at) => typeof id !== 'string' || id !== given[at])) {
    throw indexMismatch('The index lists other parts than the model on screen.');
  }
  return true;
}

// A value with no view into the display file's buffer: typed arrays are copied out (the buffer holds a second copy of
// every drawn array, which must not be kept alive by a snap array), plain arrays and objects are copied through.
export function detached(value) {
  if (ArrayBuffer.isView(value)) return value.slice();
  if (Array.isArray(value)) return value.map(detached);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, detached(item)]));
  return value;
}

// The field copy, after checkIndex: each part's index fields into the view's own part objects (by position: the ids are
// equal in order), then the payload's. A field the final display lacks is null, as one it holds as null.
export function copyIndex(view, index) {
  const given = index.shapes.parts;
  view.shapes.parts.forEach((part, at) => {
    for (const field of INDEX_PART_FIELDS) part[field] = detached(given[at][field] ?? null);
  });
  for (const field of INDEX_PAYLOAD_FIELDS) view[field] = detached(index[field] ?? null);
  return view;
}
