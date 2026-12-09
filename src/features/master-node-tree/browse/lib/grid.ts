/**
 * The stage's dot grid reads as an infinite canvas (spec stage-grid): the dots
 * pan with the camera and their spacing follows the zoom. Two dot levels are
 * cross-faded (01f, G4A), so the spacing never halves or doubles in one frame:
 * the coarse level is drawn in full and the in-between dots of the next finer
 * level fade in as the view zooms in, until at the top of the octave they
 * complete the finer grid and the next octave starts from exactly that
 * picture. browse-stage.css paints the four layers from the values here, so
 * the grid is arithmetic on the camera rather than a second transform.
 */

/** The grid's pitch in world pixels: the recipe's `--k-space-20` tile. */
const BASE_PITCH = 20

/**
 * The smallest on-screen spacing that still reads as a grid. The fine level
 * stays in one octave, [MIN_PITCH, MIN_PITCH * 2).
 */
const MIN_PITCH = 14

/** What browse-stage.css needs to paint the two levels. */
export interface MasterNodeTreeGridLevels {
  /** The repeating tile, in screen pixels: the coarse spacing S, twice the fine one. */
  tile: number
  /** The fine spacing s = S / 2, where the in-between dots sit, in [14, 28). */
  half: number
  /** How far the in-between dots have faded in, 0 to 1 (a smoothstep). */
  fade: number
  /**
   * Where the tile starts, so a coarse dot sits on the world origin's place on
   * screen: the camera within one tile, less half a tile (the gradient draws
   * its dot at the tile's centre).
   */
  x: number
  y: number
}

const smoothstep = (t: number) => t * t * (3 - 2 * t)

/**
 * The two levels at a camera (G4A): `raw = 20 × zoom`, `L = log2(raw / 14)`,
 * `n = floor(L)`, `f = L − n`; the fine spacing `s = raw / 2^n` and the tile
 * `S = 2s`; the in-between dots fade by `smoothstep(f)`. A zoom that is not a
 * positive finite number has no scale to follow, so it falls back to the world
 * pitch with nothing fading.
 */
export function masterNodeTreeGridLevels(camera: {
  x: number
  y: number
  scale: number
}): MasterNodeTreeGridLevels {
  const zoom = camera.scale
  if (!Number.isFinite(zoom) || zoom <= 0) {
    return {
      tile: BASE_PITCH,
      half: BASE_PITCH / 2,
      fade: 0,
      x: masterNodeTreeGridOffset(camera.x, BASE_PITCH) - BASE_PITCH / 2,
      y: masterNodeTreeGridOffset(camera.y, BASE_PITCH) - BASE_PITCH / 2,
    }
  }
  const raw = BASE_PITCH * zoom
  const level = Math.log2(raw / MIN_PITCH)
  const octave = Math.floor(level)
  const half = Math.min(MIN_PITCH * 2, Math.max(MIN_PITCH, raw / 2 ** octave))
  const tile = half * 2
  return {
    tile,
    half,
    fade: smoothstep(Math.min(1, Math.max(0, level - octave))),
    x: masterNodeTreeGridOffset(camera.x, tile) - half,
    y: masterNodeTreeGridOffset(camera.y, tile) - half,
  }
}

/**
 * The positive remainder of `value` by `pitch` (−7 at pitch 20 is 13). The
 * grid repeats every tile, so shifting the pattern by the remainder puts the
 * dots under the same world positions the camera moved them to, without an
 * offset that grows with the pan.
 */
export function masterNodeTreeGridOffset(value: number, pitch: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(pitch) || pitch <= 0) return 0
  return ((value % pitch) + pitch) % pitch
}
