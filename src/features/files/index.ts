// Public API of the files feature slice: file Version History, exact-version
// inspection, and the shared 2D comparison kernel.
// Other code (incl. tests via deep paths) imports files ONLY through this barrel.
//
// See docs/architecture/workspace-feature-slices.md.
export { VersionHistoryModal } from './VersionHistoryModal'
export { VersionCompare } from './VersionCompare'
export {
  exactVersionInspectionMatches,
  type ExactVersionIdentity,
} from './lib/exact-version-inspection'
