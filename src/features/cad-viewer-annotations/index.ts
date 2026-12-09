// Public API of the CAD viewer's annotations (cad-lab-port-v2 card 7.3b): GD&T frames, datums, texts, finishes and
// welds on the server, the service the node viewer's host passes to the lab module.
export {
  annotationViewFromWire,
  createCadAnnotationsLine,
  createCadAnnotationsService,
  recordOf,
  refreshNotice,
  type CadAnnotationsLine,
  type CadAnnotationsService,
  type CadAnnotationsServiceOptions,
} from './annotations-service'
export {
  CadAnnotationsError,
  createCadAnnotationsRuntime,
  type CadAnnotationsRuntime,
  type CadAnnotationWire,
} from './annotations-runtime-client'
