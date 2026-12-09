// Public API of Place Pin with the app's New issue form (cad-lab-port-v2 card 5.3): the host's side of the lab's
// draft hand-off, module first (the viewer's card wiring waits for its frame).
export {
  createCadPinDraft,
  type CadPinDraft,
  type CadPinDraftOptions,
  type CadPinDraftSession,
} from './pin-draft-controller'
export { useCadPinDraftSession } from './use-cad-pin-draft-session'
export { pinGeometryFromDraft, type CadPinDraftGeometry } from './lib/pin-draft-geometry'
export { pinFeatureWord, pinPartName, pinTargetLine } from './lib/pin-draft-words'
export {
  publishCadPinOnProjectFile,
  type CadPinProjectFileInput,
} from './publish-on-project-file'
