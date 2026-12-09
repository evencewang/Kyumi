export type ClientErrorKind = 'react_render'

export interface ClientErrorReport {
  incident_id: string
  kind: ClientErrorKind
  message: string
  stack?: string
  component_stack?: string
  route_path: string
}
