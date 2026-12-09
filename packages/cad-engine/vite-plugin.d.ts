// Types of @kyumi-ai/cad-engine/vite (vite-plugin.js): the Vite plugin the app's vite.config.ts and vitest.config.ts use.
import type { Plugin } from 'vite'

/** Options for the package's own tests; the app passes none. */
export interface CadEngineOptions {
  /** Another externalization spec than three-cad-viewer-externals.json. */
  spec?: object
  /** Another three-cad-viewer ESM file than the one next to the package's resolved entry. */
  library?: string
  /** Another engine source folder than the package's src/. */
  sourceDir?: string
}

/** The engine's inert stylesheet imports, the three-cad-viewer three.js externalization and its guards. */
export function cadEngine(options?: CadEngineOptions): Plugin
export default cadEngine
