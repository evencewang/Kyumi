// Public API of the CAD viewer's measuring service (cad-lab-port-v2 card 6.2): the geometry service the node viewer's
// host passes to the lab module.
export {
  createCadGeometryService,
  NO_ACCESS_LINE,
  refusalAnswer,
  type CadGeometryService,
  type CadGeometryServiceOptions,
  type CadMeasureAnswer,
} from './geometry-service'
export { warmUpRequest } from './lib/warm-up-request'
