// A build's view display, made from its full display file (attach-cad-index-after-view, design "Verification"; AUTHORING
// C2): the final drawing with every index field null. Pure, with no imports, so a fixture script outside the engine's
// harness can use it too. Both functions take a display file's bytes (`KCD1`, not gzipped) and return a new Uint8Array;
// only the header's JSON is written again, padded with spaces to a multiple of 8 bytes as the converter pads it
// (display_format.py), so the buffers, and with them the drawn arrays, are the full file's bytes.

const MAGIC = [0x4b, 0x43, 0x44, 0x31] // "KCD1"

/**
 * The display file with its header changed: `edit(header)` changes the parsed header ({format, version, byteOrder,
 * byteLength, buffers, payload}) in place, or returns another one. For the mismatch cases (another bundle id, another
 * generation, another part id, an extra part) and for other fixtures of a test.
 */
export function editDisplayHeader(bytes, edit) {
  const source = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  if (source.byteLength < 8 || MAGIC.some((byte, index) => source[index] !== byte)) throw new Error('Not a Kyumi CAD display file')
  const length = new DataView(source.buffer, source.byteOffset, source.byteLength).getUint32(4, true)
  if (8 + length > source.byteLength) throw new Error('The display file is truncated')
  const header = JSON.parse(new TextDecoder().decode(source.subarray(8, 8 + length)))
  const json = new TextEncoder().encode(JSON.stringify(edit(header) ?? header))
  const padded = json.byteLength + (-json.byteLength & 7)
  const buffers = source.subarray(8 + length)
  const out = new Uint8Array(8 + padded + buffers.byteLength)
  out.set(MAGIC, 0)
  new DataView(out.buffer).setUint32(4, padded, true)
  out.set(json, 8)
  out.fill(0x20, 8 + json.byteLength, 8 + padded)
  out.set(buffers, 8 + padded)
  return out
}

/**
 * The view display of a full display's bytes, as the converter's view pass writes it (C2): on every part
 * `geometryClass`, `capEligible` and `topologyDigest` are null; `snapGeometry` is null for every part id; `validation` is
 * null; `skippedGeometry` holds only what the view pass knows (its `snapGeometry` entries go). Every other field and
 * every buffer stay.
 */
export function viewDisplay(bytes) {
  return editDisplayHeader(bytes, (header) => {
    const payload = header.payload
    const parts = payload.shapes?.parts ?? []
    for (const part of parts) {
      part.geometryClass = null
      part.capEligible = null
      part.topologyDigest = null
    }
    payload.snapGeometry = Object.fromEntries(parts.map((part) => [part.id, null]))
    payload.validation = null
    payload.skippedGeometry = (payload.skippedGeometry ?? []).filter((entry) => entry?.kind !== 'snapGeometry')
  })
}
