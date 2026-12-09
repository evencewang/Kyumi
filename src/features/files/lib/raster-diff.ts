import pixelmatch from 'pixelmatch'

export const OLD_ONLY_COLOR = [220, 38, 38] as const
export const NEW_ONLY_COLOR = [5, 150, 105] as const
export const IGNORED_ANTIALIAS_COLOR = [217, 119, 6] as const
export const MAX_DIFF_DIMENSION = 3_072
export const MAX_DIFF_PIXELS = 4_000_000

export interface RasterDiffResult {
  data: Uint8ClampedArray<ArrayBuffer>
  mismatchPixels: number
}

export interface ComparisonPageState {
  totalPages: number
  oldPagePresent: boolean
  newPagePresent: boolean
}

export function fitRasterDimensions(width: number, height: number) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error('Raster dimensions must be positive finite numbers.')
  }

  const scale = Math.min(
    1,
    MAX_DIFF_DIMENSION / width,
    MAX_DIFF_DIMENSION / height,
    Math.sqrt(MAX_DIFF_PIXELS / (width * height)),
  )

  return {
    width: Math.max(1, Math.floor(width * scale)),
    height: Math.max(1, Math.floor(height * scale)),
    scale,
  }
}

export function comparisonPageState(
  currentPage: number,
  oldNumPages: number,
  newNumPages: number,
): ComparisonPageState {
  return {
    totalPages: Math.max(1, oldNumPages, newNumPages),
    oldPagePresent: currentPage <= Math.max(1, oldNumPages),
    newPagePresent: currentPage <= Math.max(1, newNumPages),
  }
}

export function compareRasterData(
  oldPixels: Uint8ClampedArray,
  newPixels: Uint8ClampedArray,
  width: number,
  height: number,
): RasterDiffResult {
  const output = new Uint8ClampedArray(new ArrayBuffer(width * height * 4))
  const mismatchPixels = pixelmatch(oldPixels, newPixels, output, width, height, {
    threshold: 0.1,
    includeAA: false,
    alpha: 0.16,
    aaColor: [...IGNORED_ANTIALIAS_COLOR],
    diffColor: [...OLD_ONLY_COLOR],
    diffColorAlt: [...NEW_ONLY_COLOR],
  })
  return { data: output, mismatchPixels }
}
