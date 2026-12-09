// Public API of the model-structure feature - the ONLY surface application code may import.
// ModelStructureViewer is deliberately NOT re-exported: the workspace viewer stage
// leaf-imports it via a lazy dynamic import (the same sanctioned code-splitting
// pattern as ModelViewer - see eslint.config.js), so the three.js/@three.ez payload
// never reaches the main bundle. Everything else (gesture lib, maps lib, tree rows)
// is internal to the slice; tests reach internals via deep paths.
// See docs/architecture/workspace-feature-slices.md.
export { ASSEMBLY_VIEW_ENABLED } from './flag'
export { ModelStructurePanel } from './ModelStructurePanel'
export { useModelStructure, usableManifest, isUnsupportedManifestVersion } from './use-model-structure'
export { useProjectCadVersions } from './use-project-cad-versions'
export { useModelStructureSelectionStore } from './model-structure-selection-store'
export type {
  ModelStructureExtractionStatus,
  ModelStructureManifest,
  ModelStructureResponse,
  CadVersionEntry,
} from './types'
