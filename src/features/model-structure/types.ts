// Wire contract for GET /v1/files/{file_version_id}/assembly (kyumi-restapi-main,
// openspec capability `assembly-extraction`). The typed response is a SUPERSET of the
// stored manifest: the backend swaps each geometry's `display_glb`/`proxy_glb` storage
// path for a short-lived signed URL and passes every other field through verbatim.
//
// Forward-compat (do not drop): the future cross-version diff joins on the identity
// keys (`product_id`, `product_name`, `geo_fingerprint`) PLUS tree position
// (`node.parent` / the `instance_id` occurrence path). Both halves must survive the
// client boundary, even though the POC UI only reads names, face counts, and URLs.

export type ModelStructureExtractionStatus =
  | 'pending'
  | 'running'
  | 'ready'
  | 'failed'
  | 'skipped_flattened'
  | 'skipped_unavailable'

export type InstanceId = string
export type NodeId = string
export type GeometryId = string

/** Reserved vocabulary for the future cross-version diff (`mode: 'diff'` reads a
 * `Map<InstanceId, ChangeType>` decoration). Unused in v1 — do not remove. */
export type ChangeType = 'unchanged' | 'modified' | 'moved' | 'added' | 'removed'

export interface AssemblyGeoFingerprint {
  hash: string
  volume: number
  area: number
  principal_moments: number[]
  handedness: number
  /** Scalar bounding-box diagonal (mm); backend emits a `float`. Informational —
   * carried on the fingerprint but deliberately outside its hash. */
  bbox_diag: number | null
}

export interface AssemblyGeometry {
  id: GeometryId
  name: string | null
  /** CAD-assigned product identity — a cross-version diff join key. */
  product_id: string | null
  product_name: string | null
  /** Pose/deflection-independent fingerprint — a cross-version diff join key. */
  geo_fingerprint: AssemblyGeoFingerprint | null
  color: [number, number, number] | null
  /** [minX, minY, minZ, maxX, maxY, maxZ] in millimeters. */
  bbox_mm: number[] | null
  /** Raw storage path (never signed — the viewer loads GLBs, not STEP). */
  source_step: string | null
  /** Signed URL when renderable and export succeeded. `null` is the SOLE render-skip
   * signal (`renderable` says why: false = faceless leaf, true = export failed). */
  display_glb: string | null
  /** Signed URL for the proxy LOD; `null` alone just means a light component. */
  proxy_glb: string | null
  instance_count: number
  renderable: boolean
  display_face_count: number | null
}

export interface ModelStructureNode {
  id: NodeId
  name: string | null
  type: 'assembly' | 'component'
  parent: NodeId | null
  /** Present on `assembly` nodes. */
  children?: NodeId[]
  /** Present on `component` leaves. A leaf's node id equals its instance_id (both are
   * the occurrence path) — subtree resolution is a DFS over `children`, never a join
   * through `geometry_id` (that relation is many-to-many). */
  geometry_id?: GeometryId
}

export interface ModelStructureInstance {
  /** Occurrence path — unique per placement; equals the component leaf's node id. */
  instance_id: InstanceId
  geometry_id: GeometryId
  parent: NodeId | null
  name: string | null
  /** Accumulated WORLD placement: 16 floats, column-major (THREE.Matrix4.fromArray
   * order), right-handed, millimeters. */
  transform: number[]
  color: [number, number, number] | null
}

export interface ModelStructureManifest {
  manifest_version: number
  source_file_version_id: string
  has_model_structure: boolean
  schema: string | null
  unit: string
  /** Deliberately "mm" (not glTF's nominal meters) so GLB vertices and the mm instance
   * transforms compose directly. */
  glb_unit: string
  extractor: Record<string, unknown>
  counts: Record<string, number>
  root_ids: NodeId[]
  nodes: ModelStructureNode[]
  instances: ModelStructureInstance[]
  geometries: AssemblyGeometry[]
  /** Diagnostic-only, never a render signal — an entry here (e.g. a fingerprint-stage
   * failure) can belong to a geometry that renders fine. */
  skipped_components: Array<Record<string, unknown>>
}

export interface ModelStructureResponse {
  file_version_id: string
  status: ModelStructureExtractionStatus
  has_model_structure: boolean | null
  reason: string | null
  step_schema: string | null
  counts: Record<string, number> | null
  glb_unit: string | null
  manifest_path: string | null
  manifest: ModelStructureManifest | null
  manifest_url: string | null
  error_code: string | null
  error_message: string | null
  created_at: string | null
  updated_at: string | null
}

/** The manifest contract version this viewer understands. The backend pins
 * `manifest_version` exactly so consumers can branch; an unrecognized version must
 * surface an "unsupported" state instead of mis-rendering (the diff work will bump it). */
export const SUPPORTED_MANIFEST_VERSION = 1

export function isSupportedManifest(
  manifest: ModelStructureManifest | null | undefined,
): manifest is ModelStructureManifest {
  return manifest?.manifest_version === SUPPORTED_MANIFEST_VERSION
}

/** One 3D file version in the assembly dropdown (a LIST on purpose — a future
 * compare-two-versions selector is a second selection over the same source). */
export interface CadVersionEntry {
  fileId: string
  fileName: string
  versionId: string
  versionNumber: number
  createdAt: string
  /** The save's human note — feeds the save-identity fallback in the dropdown. */
  changeSummary: string | null
}
