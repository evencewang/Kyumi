// The binary display file (card G4, format "A1i"; the writer is server/display_format.py). Pure: no DOM, no Three.js.
//
// decodeDisplay turns the file into today's display payload, with typed arrays where JSON had plain arrays:
// Float32Array drawing data (vertices, normals, edge polylines), Uint32Array triangle indices, Float64Array exact data
// (obj_vertices and the flat snapGeometry arrays, where NaN means null: tripleAt reads it as unavailable), Int32Array
// edgeVertices, and Uint8Array or Uint16Array counts and types. Views into the file's buffer are not copied.
// A repeated part arrives once plus a 4x4 matrix per copy; the copy is baked back into world coordinates here, so the
// engine sees today's parts unchanged.

export const DISPLAY_MAGIC = 'KCD1';
export const DISPLAY_FORMAT = 'kyumi-cad-display';
export const DISPLAY_VERSION = 1;
export const DISPLAY_CONTENT_TYPE = 'application/vnd.kyumi.cad-display';

const ARRAYS = {f32: Float32Array, f64: Float64Array, u32: Uint32Array, u16: Uint16Array, u8: Uint8Array, i32: Int32Array};
const natural = value => Number.isInteger(value) && value >= 0;

export function isDisplayFile(buffer) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 8) return false;
  const bytes = new Uint8Array(buffer, 0, 4);
  return String.fromCharCode(...bytes) === DISPLAY_MAGIC;
}

// `drawing: false` (attach-cad-index-after-view, design Decision 4): the payload for its index fields only. The header is
// read and every reference resolved as always, and the drawing work is left out: triangle indices are not widened and a
// repeated part is not baked (it keeps `shape.instance` and has no vertices, normals or edges of its own). The attach
// reads a build's final display this way: the model it belongs to is already drawn.
export function decodeDisplay(buffer, {drawing = true} = {}) {
  if (!isDisplayFile(buffer)) throw new Error('Not a Kyumi CAD display file');
  const length = new DataView(buffer).getUint32(4, true);
  if (length % 8) throw new Error('The display header is not padded to 8 bytes');
  if (8 + length > buffer.byteLength) throw new Error('The display file is truncated');
  let header;
  try { header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, length))); } catch { throw new Error('The display header is not JSON'); }
  if (header?.format !== DISPLAY_FORMAT || header.version !== DISPLAY_VERSION || header.byteOrder !== 'little') {
    throw new Error(`Unsupported display format ${header?.format} ${header?.version}`);
  }
  if (!natural(header.byteLength) || !Array.isArray(header.buffers)) throw new Error('The display header has no buffer table');
  const base = 8 + length;
  if (base + header.byteLength > buffer.byteLength) throw new Error('The display file is truncated');
  const views = header.buffers.map(entry => {
    const Type = ARRAYS[entry?.dtype];
    const {count, offset} = entry || {};
    if (!Type || !natural(offset) || !natural(count) || offset % 8 || offset + count * Type.BYTES_PER_ELEMENT > header.byteLength) {
      throw new Error('A display buffer is out of range');
    }
    return new Type(buffer, base + offset, count);
  });
  const payload = resolve(header.payload, views);
  if (!drawing) return payload;
  const parts = payload.shapes?.parts || [];
  // three-cad-viewer draws Uint32 indices (it copies anything else); widen Uint16 once and keep repeats sharing it.
  const widened = new Map();
  const wide = array => array instanceof Uint32Array ? array : widened.get(array) || widened.set(array, Uint32Array.from(array)).get(array);
  for (const part of parts) if (part.shape?.triangles) part.shape.triangles = wide(part.shape.triangles);
  for (const [index, part] of parts.entries()) {
    const instance = part.shape?.instance;
    if (!instance) continue;
    // The original comes earlier and is not itself a repeat (the writer's rule).
    const original = natural(instance.of) && instance.of < index ? parts[instance.of]?.shape : null;
    if (!original || original.instance || !Array.isArray(instance.matrix) || instance.matrix.length !== 16) throw new Error('A repeated part has no original');
    part.shape.vertices = bake(original.vertices, instance.matrix, true);
    part.shape.normals = bake(original.normals, instance.matrix, false);
    part.shape.edges = bake(original.edges, instance.matrix, true);
    delete part.shape.instance;
  }
  return payload;
}

// point' = M · point (or R · direction for normals), in double precision, stored as Float32 like any drawing array.
export function bake(source, m, point) {
  const out = new Float32Array(source.length);
  for (let i = 0; i < source.length; i += 3) {
    const x = source[i], y = source[i + 1], z = source[i + 2];
    if (point) {
      out[i] = m[0] * x + m[1] * y + m[2] * z + m[3];
      out[i + 1] = m[4] * x + m[5] * y + m[6] * z + m[7];
      out[i + 2] = m[8] * x + m[9] * y + m[10] * z + m[11];
    } else {
      out[i] = m[0] * x + m[1] * y + m[2] * z;
      out[i + 1] = m[4] * x + m[5] * y + m[6] * z;
      out[i + 2] = m[8] * x + m[9] * y + m[10] * z;
    }
  }
  return out;
}

function resolve(value, views) {
  if (Array.isArray(value)) return value.map(item => resolve(item, views));
  if (value && typeof value === 'object') {
    const keys = Object.keys(value);
    if (keys.length === 1 && keys[0] === '$b') {
      const view = natural(value.$b) ? views[value.$b] : null;
      if (!view) throw new Error('A display buffer is missing');
      return view;
    }
    for (const key of keys) value[key] = resolve(value[key], views);
  }
  return value;
}

// Card 2.30 (CC15): the app's signed link serves the stored `display.bin.gz` as it is, raw gzip with no Content-Encoding,
// so the browser hands the bytes over still compressed. They are known by gzip's own magic (1f 8b), which the display
// file's "KCD1" never starts with; a body the browser already decoded (Content-Encoding: gzip), and the lab API's plain
// file, are read as before.
export const isGzip = buffer => buffer instanceof ArrayBuffer && buffer.byteLength >= 2
  && new Uint8Array(buffer, 0, 1)[0] === 0x1f && new Uint8Array(buffer, 1, 1)[0] === 0x8b;
export async function gunzip(buffer) {
  const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
}

// The display payload from a /api/import or /api/demo answer, or the app's signed link: the binary file (gzipped or not),
// or JSON (an error, or a service that still sends the old display JSON). An error answer throws with the service's message.
// `drawing` is the decode's own option (decodeDisplay), for readDisplayIndex below; a call with the answer alone, which is
// the published form (index.d.ts), reads it as it always has.
export async function readDisplayResponse(response, {drawing = true} = {}) {
  const type = response.headers?.get?.('content-type') || '';
  if (!response.ok || type.includes('json')) {
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Import failed');
    return data;
  }
  const buffer = await response.arrayBuffer();
  return decodeDisplay(isGzip(buffer) ? await gunzip(buffer) : buffer, {drawing});
}

// The same answer read for its index only (attach-cad-index-after-view, design Decision 4): the same read and gunzip, then
// the decode without the drawing work, so the final display of a model that is already on screen costs its header alone.
export function readDisplayIndex(response) {
  return readDisplayResponse(response, {drawing: false});
}

// The tree the lab hands the viewer: a deep copy of the shapes tree, as structuredClone gave, except that the typed
// arrays are shared with the lab's own payload instead of being cloned here (the lab's modules only read them).
// three-cad-viewer still makes its own copy inside render() (structuredClone of the whole tree), which for typed arrays
// is now a fast buffer copy rather than a walk over millions of numbers; it never writes into the lab's arrays.
export function viewerShapes(value) {
  if (ArrayBuffer.isView(value)) return value;
  if (Array.isArray(value)) return value.map(viewerShapes);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value)) out[key] = viewerShapes(value[key]);
    return out;
  }
  return value;
}
