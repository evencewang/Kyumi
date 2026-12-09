// The number row and the Parent assembly trigger's look (03b): New part and
// the New draft window's Based on share them.
import './create-fields.css'

// The create windows' shared Files zone (03c-1): New part / New
// sub-assembly, the commit window and the New project window stand on it.
export {
  FileRowGlyph,
  FilesZone,
  FilesZoneRelated,
  type FilesZoneFailure,
  type FilesZoneProps,
  type FilesZoneRelatedProps,
  type FilesZoneRelatedRow,
  type FilesZoneSeat,
  type FilesZoneSlot,
} from './FilesZone'
export { carriesFiles, FILES_ZONE_ROW_GLOW_MS, useArrivalGlow } from './files-zone-state'
export { ImageGlyph } from './ImageGlyph'
